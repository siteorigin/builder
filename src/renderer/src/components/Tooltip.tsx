import * as Tip from '@radix-ui/react-tooltip';
import { DEFAULT_SHORTCUTS } from '@shared/shortcuts';
import {
  cloneElement,
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  type SyntheticEvent
} from 'react';
import { ariaKeys, controlShortcut, type ControlShortcut, type ShortcutId } from '../lib/shortcut-reference';
import { shortcutLabel } from '../lib/shortcut-keys';
import { api, useStore } from '../store';

/** How long the pointer rests on a control before its tooltip shows. */
export const TOOLTIP_DELAY = 375;
/** For this long after a tooltip closes, the next control's shows at once: moving along a row of controls reads each. */
export const TOOLTIP_HANDOFF = 300;
/** A scroll this soon after a tooltip shows is the one that brought its newly focused control into view. */
const SETTLE_MS = 200;
/** How long the pointer stays in a frame before the tooltip gives way: not for one crossing a sliver of it on its way to the bubble. */
const FRAME_GRACE = 120;

const Shared = createContext(false);

/**
 * The one delay and handoff every tooltip under it shares (the app's root has it). Inside another it adds nothing, so a
 * part of the app drawn on its own (a test's rail) can carry one without splitting the app's.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  if (useContext(Shared)) return children;
  return (
    <Tip.Provider delayDuration={TOOLTIP_DELAY} skipDelayDuration={TOOLTIP_HANDOFF}>
      <Shared.Provider value>{children}</Shared.Provider>
    </Tip.Provider>
  );
}

/** A tooltip on screen: how to close it, and when it showed. */
interface Entry {
  close: () => void;
  openedAt: number;
}

/** The tooltips on screen: one, or for a moment while the next takes over. */
const open = new Set<Entry>();

/** Closes the tooltips on screen, saying whether there was one: Escape is then the tooltip's alone. */
export function dismissTooltip(): boolean {
  if (!open.size) return false;
  for (const entry of [...open]) entry.close();
  return true;
}

/**
 * Told of Escape before anything else in the editor hears it, the tooltips included (#4594): a preview of something
 * pointed at (a style variation, a style's option) ends on the first Escape wherever focus is. Each says whether it
 * takes the key: one that does keeps it from the rest of the editor, as a tooltip does; one that does not (an option
 * of an open list, which the list's own Escape closes) only ends its preview. Returns the way to stop being told.
 */
const onEscape = new Set<() => boolean>();
export function onEditorEscape(fn: () => boolean): () => void {
  onEscape.add(fn);
  return () => void onEscape.delete(fn);
}

/**
 * Escape pressed over the editor: previews pointed at end, then the tooltips close. Whether either took the key. Held
 * down, its repeats go where the first press went: one taken here keeps the rest from the editor's own Escape.
 */
let tookEscape = false;
export function escapeOverEditor(repeat = false): boolean {
  if (repeat) return tookEscape;
  let took = false;
  for (const fn of [...onEscape]) took = fn() || took;
  tookEscape = dismissTooltip() || took;
  return tookEscape;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  // Escape closes the tooltip and does nothing else (WCAG 1.4.13): not the selection, a workspace or a dialog behind it.
  // Listened for from when the module loads, ahead of every listener the editor adds as it mounts.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || !escapeOverEditor(e.repeat)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true
  );
  // A scroll anywhere in the window closes it, a pane beside the control's too: what it points at may have moved.
  window.addEventListener(
    'scroll',
    () => {
      for (const entry of [...open]) if (performance.now() - entry.openedAt >= SETTLE_MS) entry.close();
    },
    true
  );
  // Where the pointer is, as far as the window last heard: in a frame (the preview) or on the window's own controls.
  window.addEventListener(
    'pointerover',
    (e) => {
      inFrame = e.target instanceof HTMLIFrameElement;
      if (inFrame) return pointerInFrame();
      // Back on the window's controls: a wait begun in the frame is over, and the next crossing waits afresh.
      hostAt = performance.timeOrigin + e.timeStamp;
      if (frameTimer) clearTimeout(frameTimer);
      frameTimer = null;
    },
    true
  );
}

/** Whether the pointer is in a frame: so until the window hears it anywhere, as when it rests on the page from the start. */
let inFrame = true;
/** When the window last heard the pointer on its own controls, on the clock the page's reports use (`timeOrigin` + time). */
let hostAt = 0;
let frameTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * The pointer is in a frame (the preview's own report of a hover says so too): the tooltip on screen closes once it has
 * stayed there a moment. The frame keeps the pointer's moves from the window, so the tooltip would never hear it leave
 * the control and would stay over the page (#3762). A report made before the pointer came back to the window's controls
 * closes nothing (the tooltip there may be the one it has just opened); one made since (`at`, when the page heard the
 * pointer) says it is in the frame, even where the window never heard it go in (a frame drawn under a still pointer).
 */
export function pointerInFrame(at?: number) {
  if (typeof at === 'number' && at > hostAt) inFrame = true;
  if (!inFrame || frameTimer || !open.size) return;
  frameTimer = setTimeout(() => {
    frameTimer = null;
    if (inFrame) dismissTooltip();
  }, FRAME_GRACE);
}

/**
 * For a control whose text is cut short (an ellipsis, a line clamp): true while all of it shows, so a tooltip that would
 * only repeat it stays shut. Passed as a Tooltip's `skip`; the control or anything inside it may be the cut-short part.
 */
export function untruncated(el: HTMLElement): boolean {
  return ![el, ...el.querySelectorAll<HTMLElement>('*')].some(
    (n) => n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1
  );
}

/** The control's own menu or popover is open: it has one to open (a menu, a list) and says so. A plain disclosure (a folded row) has none. */
const popupOpen = (el: Element | null | undefined) =>
  !!el && el.getAttribute('aria-expanded') === 'true' && !!el.getAttribute('aria-haspopup') && el.getAttribute('aria-haspopup') !== 'false';

/** Whether a closed picker has to cut the option it shows: measured, since a select never reports its overflow. */
const pickerCut = (el: HTMLSelectElement) => {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return false;
  const css = getComputedStyle(el);
  ctx.font = css.font;
  // Its padding, which holds the arrow, takes the rest of the box.
  return (
    ctx.measureText(el.selectedOptions[0]?.text ?? '').width > el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
  );
};

/** Whether the control, or text inside it, is cut short (an ellipsis) or wraps out of its box. */
const isClipped = (el: Element) =>
  el instanceof HTMLSelectElement
    ? pickerCut(el)
    : [el, ...el.querySelectorAll('*')].some(
        (e) =>
          e instanceof HTMLElement &&
          (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1) &&
          getComputedStyle(e).overflow !== 'visible'
      );

/** Whether the control is out of the person's reach: gone from the page, behind a dialog (inert), or not on screen. */
const unreachable = (el: Element) => !el.isConnected || !!el.closest('[inert]') || !el.checkVisibility({ visibilityProperty: true });

/** The controls with a tooltip on screen or on its way, and what each does once it is out of reach. */
const watched = new Set<{ el: Element; lost: () => void }>();
let reach: MutationObserver | null = null;
/**
 * Calls `lost` when `el` goes out of reach under a pointer that has not moved, which no pointer event says: a keyboard
 * command opened a dialog over it, or hid or removed the surface it is on (#6037). Anything on the page can hide it (an
 * attribute of any ancestor), so the whole page is watched, but only while there is a tooltip to close. Returns what stops it.
 */
function watchReach(el: Element, lost: () => void): () => void {
  const watch = { el, lost };
  watched.add(watch);
  if (!reach) {
    reach = new MutationObserver(() => {
      for (const w of [...watched]) if (watched.has(w) && unreachable(w.el)) w.lost();
    });
    reach.observe(document, { subtree: true, childList: true, attributes: true });
  }
  return () => {
    watched.delete(watch);
    if (watched.size) return;
    reach?.disconnect();
    reach = null;
  };
}

/** A pointer button is down somewhere: a press or a drag in progress, which no tooltip opens over. */
let held = false;
/** When it went down: a release the window never heard (inside the preview's frame, a native menu) lapses on its own. */
let heldAt = 0;
const HELD_LAPSE = 10_000;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pointerdown', () => ((held = true), (heldAt = performance.now())), true);
  for (const type of ['pointerup', 'pointercancel', 'dragend']) window.addEventListener(type, () => (held = false), true);
  // The window itself losing focus (not a control in it), to the preview's frame or another app, ends a press whose
  // release it never heard, and closes the tooltip on screen: the person has gone elsewhere (#3762).
  window.addEventListener(
    'blur',
    (e) => {
      if (e.target !== window) return;
      held = false;
      dismissTooltip();
    },
    true
  );
}

/** Set while the app, not the person, puts focus back on a control (a menu returning to its button). */
let quiet = false;

/**
 * Where the pointer stood when what was under it changed by itself (a list row it moved slid another under it): no
 * tooltip opens until the pointer moves from there, so the result is seen rather than covered (#5926).
 */
let still: { x: number; y: number } | null = null;
/** Where the pointer last really was. */
let pointerAt = { x: Number.NaN, y: Number.NaN };
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener(
    'pointermove',
    (e) => {
      if (!e.isTrusted) return;
      if (still && (e.clientX !== still.x || e.clientY !== still.y)) still = null;
      pointerAt = { x: e.clientX, y: e.clientY };
    },
    true
  );
  // A drag sends no pointer moves: where it is held, and where it is let go, come from the drag's own events.
  for (const type of ['dragover', 'drop'] as const)
    window.addEventListener(type, (e) => e.isTrusted && (pointerAt = { x: e.clientX, y: e.clientY }), true);
}

/**
 * A tooltip `offset` that stands the bubble just past the sidebar's edge that faces the canvas, so the control it
 * explains, and its neighbours in the sidebar, stay in view beside it: a Layers row's explanation (#6066), a column
 * layout's shape in Insert (#6831). The editor mirrors right to left, the sidebar with it: its canvas side is then its
 * left, where the bubble asked for on the right turns, with no room past the window's edge.
 */
export const pastSidebar = (control: HTMLElement) => {
  const panel = control.closest('.side-panel')?.getBoundingClientRect();
  if (!panel) return 6;
  const box = control.getBoundingClientRect();
  return Math.max(6, (control.matches(':dir(rtl)') ? box.left - panel.left : panel.right - box.right) + 10);
};

/** Closes the tooltip on screen and opens none until the pointer moves: what is under it changed, not the person. */
export function holdTooltipsForPointer() {
  still = { ...pointerAt };
  dismissTooltip();
}

/** Focuses `el` without opening its tooltip: the person did not move there, so there is nothing new to name. */
export function quietFocus(el: HTMLElement, options?: FocusOptions) {
  quiet = true;
  try {
    el.focus(options);
  } finally {
    quiet = false;
  }
}

type Side = 'top' | 'right' | 'bottom' | 'left';
type Align = 'start' | 'center' | 'end';

/** What the tooltip reads and passes on from the control it wraps. */
type ControlProps = {
  disabled?: boolean;
  'aria-describedby'?: string;
  ref?: Ref<HTMLElement>;
};

// A new button or handler reaches Control directly. It needn't rebuild all the positioning and
// trigger components in between on every keystroke in its panel.
const CurrentControl = createContext<ReactElement<ControlProps> | null>(null);

/** What an unavailable button no longer does: a press, from the pointer or the keyboard. */
const ACTIVATION = ['onClick', 'onPointerDown', 'onPointerUp', 'onMouseDown', 'onMouseUp', 'onKeyDown', 'onKeyUp'];

/**
 * The app's tooltip (#2961), on Radix Tooltip: the control's name, its shortcut as keycaps written the platform's way
 * (from the row Settings' Keyboard shortcuts lists, by `shortcut`), and a muted line of `state`, such as why the
 * control is unavailable. It wraps one control and adds no element around it.
 *
 * - It shows after TOOLTIP_DELAY of hover, and at once moving from one control to the next; on keyboard focus
 *   (focus-visible), never on a click or a touch.
 * - Pressing the control, a scroll, the control's own menu or popover opening, and Escape close it. Escape does
 *   nothing else. So does the control going out of reach: a dialog opening over it, or its being hidden or removed.
 * - The pointer can move onto it, and it stays while the pointer is on it or the control, or the keyboard's focus is on
 *   the control (WCAG 1.4.13).
 * - A `disabled` button is kept focusable with `aria-disabled` instead, and does nothing when pressed, so its tooltip
 *   and the reason can still be reached.
 * - `keys` is a key the control answers to that Settings does not list (a formatting key, Shift+F10), written the Mac
 *   way as the lists are (`⌘B`); `skip` keeps it shut for a control it would only repeat (`untruncated`).
 * - A screen reader hears the control's own name, once: the bubble is hidden from it, the shortcut is the control's
 *   `aria-keyshortcuts` and the state its description. `label` is for a control with no visible words of its own
 *   (an icon); one with a visible label passes only `shortcut` or `state`.
 */
export function Tooltip({
  label,
  shortcut,
  keys: hint,
  state,
  side = 'bottom',
  align = 'center',
  offset = 6,
  alignOffset,
  skip,
  silent,
  show,
  clipped = false,
  className,
  children
}: {
  label?: string;
  shortcut?: ShortcutId;
  keys?: string;
  state?: string;
  side?: Side;
  /** Along that side: `start` for a control taller than the bubble whose grip is at its top (a pane's seam). */
  align?: Align;
  /** From the control's edge: past a band the control sits in (the rail). Asked as it opens, and as it is drawn again,
   *  when it depends on where the control is: past the edge of the panel a row's name sits in, clear of the row. */
  offset?: number | ((control: HTMLElement) => number);
  /** Asked as it opens, and as it is drawn again: how far along that side from where `align` puts it, past a bar beside the control. */
  alignOffset?: (control: HTMLElement) => number;
  /** Asked as it would open: true keeps it shut. */
  skip?: (control: HTMLElement) => boolean;
  /** Nothing to show for now (a name that is not cut short): the control keeps its place and its description, and the tooltip stays shut. */
  silent?: boolean;
  /**
   * Shown while true, as the keyboard's focus shows it, and closed when it turns false: an option a combobox's arrows
   * highlight while the focus stays in its field. Left unset, the pointer and focus alone show it.
   */
  show?: boolean;
  /**
   * For a name the control cuts short: the label shows only while it is cut, and never repeats it whole. A selector
   * names the parts of a control with several lines of words (a card's name, its reach): the bubble says whole each of
   * those the control cuts short as it opens, in place of `label`, and nothing it shows whole. A selector is enough on
   * its own: with no `label`, `state` or `keys`, the bubble opens only while one of those parts is cut.
   */
  clipped?: boolean | string;
  /** A class of the call site's on the bubble, for one that needs room of its own (a table row's words said whole). */
  className?: string;
  children: ReactElement<ControlProps>;
}) {
  const shared = useContext(Shared);
  /** The words a selector's parts cut short, each whole, joined; empty when none is cut. */
  const cutWords = useCallback(
    (el: Element) =>
      typeof clipped === 'string'
        ? [...el.querySelectorAll(clipped)]
            .filter(isClipped)
            .map((e) => e.textContent?.trim() ?? '')
            .filter(Boolean)
            .join(', ')
        : '',
    [clipped]
  );
  /** Whether the name is cut: anywhere in the control, or in the parts a selector names. */
  const nameCut = useCallback((el: Element) => (typeof clipped === 'string' ? !!cutWords(el) : isClipped(el)), [clipped, cutWords]);
  const [shownNow, setShown] = useState(false);
  /** Whether the name is cut short as the tooltip opens: a `clipped` control's name shows only then. */
  const [cut, setCut] = useState(false);
  /** With a selector: the words cut short as it opened, said whole in the label's place. */
  const [cutText, setCutText] = useState('');
  const [along, setAlong] = useState(0);
  const [apart, setApart] = useState(typeof offset === 'number' ? offset : 6);
  const shownRef = useRef(shownNow);
  shownRef.current = shownNow;
  /** Held open by `show`: it stays through the closes it didn't ask for (a scroll of the list it is in), as focus keeps it. */
  const kept = useRef(!!show);
  kept.current = !!show;
  const trigger = useRef<HTMLElement | null>(null);
  const anchor = useRef<(() => void) | null>(null);
  /** Pressed since the pointer came: nothing shows for the pointer until it leaves. */
  const pressed = useRef(false);
  /** Set while the keyboard's focus is opening it: a press earlier keeps away only the pointer's tooltip. */
  const focusing = useRef(false);
  /** Set while the app closes it on purpose (Escape, a press, a scroll, the next control's), past persistence. */
  const closing = useRef(false);
  /** Radix's own close, so its handoff timing hears of every close, not only the ones it made. */
  const radixClose = useRef<(() => void) | null>(null);
  const entry = useRef<Entry | null>(null);
  entry.current ??= {
    openedAt: 0,
    close: () => {
      closing.current = true;
      try {
        if (radixClose.current) radixClose.current();
        else setShown(false);
      } finally {
        closing.current = false;
      }
    }
  };
  const me = entry.current;
  /** Stops watching the control while the pointer's delay runs; null when none does. */
  const pending = useRef<(() => void) | null>(null);
  const settle = useCallback(() => {
    pending.current?.();
    pending.current = null;
  }, []);
  /** Calls the delay off, through Radix, whose timer it is. */
  const callOff = useCallback(() => {
    if (!pending.current) return;
    settle();
    radixClose.current?.();
  }, [settle]);
  // Only Edit with AI has a configurable binding. The other controls need no store subscription.
  const askAi = useStore((s) => s.settings?.shortcuts?.askAi, shortcut === 'askAi') ?? DEFAULT_SHORTCUTS.askAi;
  const keys: ControlShortcut | undefined = shortcut
    ? controlShortcut(shortcut, api.platform, askAi)
    : hint
      ? { keys: [shortcutLabel(hint, api.platform)], join: 'or', aria: ariaKeys(hint, api.platform === 'darwin') }
      : undefined;
  /** Words of its own to say, whatever the control shows: a name, keys or a state. */
  const detail = !!keys || !!state;
  const said = !!label || detail;
  // A control with nothing to say right now (a reason that only sometimes applies) shows no bubble. A selector names
  // words the control shows itself and may cut short, so it has something to say whenever one of them is cut: that is
  // measured as it would open (`vetoed`), and a row named only by its title still says the title whole when cut.
  const empty = !said && typeof clipped !== 'string';

  useEffect(() => {
    if (!shownNow || empty) return;
    me.openedAt = performance.now();
    open.add(me);
    // The control's own menu or popover opening (a combobox keeps focus as its list opens) closes it.
    const el = trigger.current;
    const watch = el ? new MutationObserver(() => popupOpen(el) && me.close()) : null;
    if (el) watch?.observe(el, { attributes: true, attributeFilter: ['aria-expanded', 'aria-haspopup'] });
    const unwatch = el ? watchReach(el, me.close) : null;
    // Gone in the moment before it was watched.
    if (el && unreachable(el)) me.close();
    return () => {
      open.delete(me);
      watch?.disconnect();
      unwatch?.();
    };
  }, [shownNow, empty, me]);

  // Removed with its control: the close goes through Radix, so the next control's wait is not skipped for good.
  useEffect(
    () => () => {
      settle();
      if (shownRef.current) me.close();
    },
    [me]
  );

  // Going silent while shown takes it down, through Radix, so its handoff timing hears of the close. So does having
  // nothing left to say, which would otherwise bring it back, unasked, when there is something again.
  // Close before paint, so a control going silent never leaves a bubble or consumes the next Escape.
  useLayoutEffect(() => {
    if (!silent && !empty) return;
    callOff();
    if (shownRef.current) me.close();
  }, [silent, empty, me]);
  // Silent or with nothing to say: the control is not Radix's to open.
  const muted = !!silent || empty;

  // What it names changed while it is up (a picker's choice): whether that is cut short is measured again.
  useEffect(() => {
    if (!shownNow || !clipped || !trigger.current) return;
    const now = nameCut(trigger.current);
    setCut(now);
    setCutText(cutWords(trigger.current));
    // It fits now and there is nothing else to say: nothing is left to show.
    if (!now && !state && !shortcut) me.close();
  }, [label, state, shortcut, shownNow, clipped, me, nameCut, cutWords]);

  // Its last words went while it was open (a seam collapsed under the keyboard's focus): it stays closed when words come back.
  // Radix already holds it shut (its open is `shownNow && !empty`), so this ends the app's own open state directly.
  useEffect(() => {
    if (shownNow && empty) setShown(false);
  }, [shownNow, empty]);

  // Asked again at each draw while it is up: what it keeps clear of can move under it (a panel resized from the keyboard).
  useEffect(() => {
    if (shownNow && alignOffset && trigger.current) setAlong(alignOffset(trigger.current));
    if (shownNow && typeof offset === 'function' && trigger.current) setApart(offset(trigger.current));
  });

  /** Nothing to say, nothing more than the control shows (a `clipped` name that fits, with nothing else to say), or out of reach. */
  const vetoed = useCallback(
    (el: HTMLElement | null) => empty || (!!el && (unreachable(el) || !!skip?.(el) || (clipped && !detail && !nameCut(el)))),
    [empty, skip, clipped, detail, nameCut]
  );

  const change = useCallback(
    (next: boolean) => {
      const byFocus = focusing.current;
      focusing.current = false;
      settle();
      const el = trigger.current;
      if (next) {
        if (vetoed(el)) return;
        // Not while a button is held down elsewhere: a drag out of a tile passes over controls, and Escape is its own.
        if (held && !byFocus && performance.now() - heldAt < HELD_LAPSE) return;
        const isCut = !!el && nameCut(el);
        // A name that fits is not repeated: with nothing else to say, nothing shows.
        if (clipped && !isCut && !detail) return;
        setCut(isCut);
        setCutText(el ? cutWords(el) : '');
        setAlong((el && alignOffset?.(el)) || 0);
        setApart(typeof offset === 'function' ? (el && offset(el)) || 6 : offset);
        // Not over a press, nor while the control's own menu or popover is open.
        if ((pressed.current && !byFocus) || popupOpen(el)) return;
        // One at a time: a tooltip the keyboard's focus is keeping gives way to the one now asked for.
        for (const other of [...open]) if (other !== me) other.close();
        anchor.current?.();
        setShown(true);
        return;
      }
      // While the keyboard's focus is on the control, or its highlight (`show`), the pointer passing over and off it does
      // not close it (WCAG 1.4.13), nor does a scroll of the list it is in.
      if (!closing.current && !pressed.current && el && (kept.current || (el === document.activeElement && el.matches(':focus-visible'))))
        return;
      setShown(false);
    },
    [settle, vetoed, nameCut, clipped, detail, cutWords, alignOffset, offset, me]
  );

  // An option the arrows highlight shows its tooltip as the keyboard's focus would, and gives it up as they move on, in
  // the same frame as the highlight. Not while it is silent or has nothing to say, nor over a press or a drag. The caller
  // keeps the other options silent while the keyboard holds the highlight, so no pointer's wait or arrival elsewhere
  // takes it over.
  const changeRef = useRef(change);
  changeRef.current = change;
  useLayoutEffect(() => {
    if (show === undefined) return;
    if (!show) {
      if (shownRef.current) me.close();
      return;
    }
    // A button down now, not one pressed on this control earlier and let go (that is the pointer's to keep quiet).
    if (muted || (held && performance.now() - heldAt < HELD_LAPSE)) return;
    settle();
    focusing.current = true;
    changeRef.current(true);
  }, [show, muted, me, settle]);

  // An option silent while the pointer moved onto it (another option's highlight held the keyboard's) speaks again where
  // the pointer now rests: its wait starts as if the pointer had just moved there, as it would have, had it not been
  // silent. Only for an option a highlight shows (`show` set): any other control waits for the pointer's next move.
  const quietAt = useRef<{ x: number; y: number } | null>(null);
  const highlighted = show !== undefined;
  useEffect(() => {
    if (muted) {
      quietAt.current = { ...pointerAt };
      return;
    }
    const was = quietAt.current;
    quietAt.current = null;
    const el = trigger.current;
    if (!highlighted || !was || !el || still || (held && performance.now() - heldAt < HELD_LAPSE)) return;
    if ((was.x === pointerAt.x && was.y === pointerAt.y) || !el.matches(':hover')) return;
    const { x: clientX, y: clientY } = pointerAt;
    el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX, clientY, pointerType: 'mouse' }));
  }, [muted, highlighted]);

  const own = children.props;
  // Only a button with something to say is kept focusable when unavailable; any other control keeps its native `disabled`.
  // Words it only might cut short are no reason to reach it.
  const disabled = !!own.disabled && children.type === 'button' && said;
  const control = cloneElement(children, {
    ...(disabled && {
      disabled: undefined,
      'aria-disabled': true,
      ...Object.fromEntries(ACTIVATION.map((name) => [name, undefined])),
      // Unavailable: a press (or Enter, or Space) does nothing, and submits no form.
      onClick: (e: SyntheticEvent) => e.preventDefault()
    }),
    ...(keys?.aria && { 'aria-keyshortcuts': keys.aria }),
    // A control's own description (the eye's, which says what pressing it does) is kept, as its own describedby is.
    ...(state && !(own as Record<string, unknown>)['aria-description'] && { 'aria-description': state })
  } as Partial<ControlProps>);

  /** The name on show: a `clipped` control's only while it is cut short (with a selector, the words cut). */
  const name = typeof clipped === 'string' ? (cut && cutText) || undefined : label && (!clipped || cut) ? label : undefined;
  /** No name on show: the state is the main line, beside the keys, rather than a muted line under keys alone. Its first
   *  line leads in full ink; any further lines (a second thing to know, a key to learn) stay muted under it. */
  const lead = !name && !!state;
  const [first, ...more] = lead ? state.split('\n') : [];

  // Keep the trigger mounted across opens and closes. The bubble has no exit animation, so the portal and
  // its presence tracking only need to exist while the tooltip is open.
  const visible = shownNow && !empty;
  const bubble = visible && (
    <Tip.Portal>
      <Tip.Content
        className={className ? `tip ${className}` : 'tip'}
        side={side}
        align={align}
        sideOffset={typeof offset === 'function' ? apart : offset}
        alignOffset={along}
        collisionPadding={8}
        aria-hidden
        // The bubble stands in a portal but React still bubbles to the control's owner: a press on it is not one on a row.
        onClick={stop}
        onDoubleClick={stop}
        onContextMenu={stop}
        onPointerDown={stop}
        onMouseDown={stop}
        onKeyDown={stop}
      >
        {(name || lead || keys) && (
          <span className="tip-main">
            {name ? (
              <span className="tip-name">{name}</span>
            ) : (
              lead && (
                <span className="tip-state tip-lead">
                  {first}
                  {more.length > 0 && (
                    // A real break, so the lines stay lines in the text as well as on screen.
                    <>
                      <br />
                      <span className="tip-more">{more.join('\n')}</span>
                    </>
                  )}
                </span>
              )
            )}
            {keys && (
              <span className="tip-keys">
                {keys.keys.map((k, i) => (
                  <Fragment key={k}>
                    {i > 0 && <span className="tip-join">{keys.join}</span>}
                    <kbd className="tip-key">{k}</kbd>
                  </Fragment>
                ))}
              </span>
            )}
          </span>
        )}
        {state && !lead && <span className="tip-state">{state}</span>}
      </Tip.Content>
    </Tip.Portal>
  );
  const wrapped = useMemo(() => {
    const tip = (
      <Tip.Root open={visible} onOpenChange={change}>
        <Tip.Trigger
          asChild
          // Focus shows the tooltip only when it is the keyboard's (Radix's own open is skipped when this prevents it).
          onFocus={(e) => {
            if (quiet || !e.currentTarget.matches(':focus-visible') || vetoed(e.currentTarget)) e.preventDefault();
            else focusing.current = true;
          }}
          // Nothing to show here: Radix is never told the pointer came, so its shared delay is left as it was.
          onPointerMove={(e) => {
            if (still || (!shownRef.current && vetoed(e.currentTarget))) return e.preventDefault();
            // Radix's delay starts here. Out of reach before it is up, the wait is called off through Radix: turned away
            // only as it opened, it would leave Radix taking a tooltip as shown, and the next control's would not wait.
            if (shownRef.current || pending.current || pressed.current) return;
            pending.current = watchReach(e.currentTarget, callOff);
          }}
          onBlur={() => (focusing.current = false)}
          // A press closes it, whether or not the control lets Radix hear it (a drag handle prevents the default).
          onPointerDown={() => {
            pressed.current = true;
            if (shownRef.current) me.close();
          }}
          onPointerLeave={() => {
            pressed.current = false;
            settle();
          }}
          // A press (Enter, Space, or the pointer) closes it on purpose, keyboard focus or not: for the close Radix makes in
          // this same handler, and no later one.
          onClick={() => {
            settle();
            closing.current = true;
            queueMicrotask(() => (closing.current = false));
          }}
          onPointerEnter={(e) => {
            // Nothing to say (or nothing more than the control shows): the pointer's arrival changes nothing, and the
            // tooltip another control holds stays.
            if (e.pointerType === 'touch' || still || vetoed(e.currentTarget)) return;
            // The pointer is on another control now: the last one's tooltip gives way at once, whatever Radix makes of
            // the path the pointer took (it waits to see whether the pointer is on its way into that tooltip).
            for (const other of [...open]) if (other !== me) other.close();
            // Radix opens on a pointer move inside the control, and ignored the one that came straight from the last
            // control. When that was the only one, the next frames ask again, so the handoff never waits for the pointer
            // to stir.
            const el = e.currentTarget;
            const { clientX, clientY, pointerId, pointerType } = e;
            let frames = 3;
            const nudge = () => {
              if (shownRef.current || pressed.current || !el.isConnected || !el.matches(':hover')) return;
              el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX, clientY, pointerId, pointerType }));
              if (--frames) requestAnimationFrame(nudge);
            };
            requestAnimationFrame(nudge);
          }}
        >
          <Control trigger={trigger} anchor={anchor} closer={radixClose} silent={muted} />
        </Tip.Trigger>
        {bubble}
      </Tip.Root>
    );
    return shared ? tip : <TooltipProvider>{tip}</TooltipProvider>;
  }, [shared, visible, change, vetoed, muted, callOff, me, settle, bubble]);
  return <CurrentControl.Provider value={control}>{wrapped}</CurrentControl.Provider>;
}

type Handler = (...args: unknown[]) => void;

const stop = (e: SyntheticEvent) => e.stopPropagation();

/**
 * Radix's trigger props on the control itself. Radix also describes the control by the open tooltip, which would read
 * its name a second time, so that is dropped here: the control keeps its own description (`state`) and nothing more.
 * Radix's click handler is its close, which `closer` keeps for the tooltip to close through.
 */
function Control({
  trigger,
  anchor,
  closer,
  silent,
  ref,
  'aria-describedby': _radix,
  'data-state': _state,
  ...radix
}: {
  trigger: RefObject<HTMLElement | null>;
  anchor: RefObject<(() => void) | null>;
  closer: RefObject<(() => void) | null>;
  silent?: boolean;
  ref?: Ref<HTMLElement>;
  'aria-describedby'?: string;
  'data-state'?: string;
} & Record<string, unknown>) {
  const control = useContext(CurrentControl)!;
  const radixClick = radix.onClick as Handler | undefined;
  closer.current = radixClick ? () => radixClick({ defaultPrevented: false }) : null;
  const own = control.props as Record<string, unknown>;
  // Silent: the control is not Radix's to open, so it never starts a delay, an open or a handoff of its own. The pointer
  // leaving it still ends what an earlier hover began, so the next one starts afresh.
  const props: Record<string, unknown> = silent
    ? Object.fromEntries(Object.entries(radix).filter(([name]) => name === 'onPointerLeave' || !/^on[A-Z]/.test(name)))
    : { ...radix };
  for (const [name, value] of Object.entries(own)) {
    const theirs = silent && name !== 'onPointerLeave' ? undefined : radix[name];
    // A prop the control leaves unset (an unavailable button's press handlers) leaves Radix's in place.
    if (value === undefined && theirs !== undefined) continue;
    // The control's own handler first, then Radix's, as Radix's Slot composes them; anything else is the control's.
    props[name] =
      /^on[A-Z]/.test(name) && typeof value === 'function' && typeof theirs === 'function'
        ? (...args: unknown[]) => ((value as Handler)(...args), (theirs as Handler)(...args))
        : value;
  }
  props['aria-describedby'] = own['aria-describedby'];
  // A new callback would detach and reattach the same element, including Radix’s anchor, on every draw.
  const ownRef = own.ref as Ref<HTMLElement> | undefined;
  // The control and its handlers are ready on mount. Giving Radix its anchor also sets state in both
  // Tooltip and Popper. Do that only on the first open, with the open itself, not for every tile scrolled
  // past. Keep it attached from then on, including if a new control takes this one's place.
  const used = useRef(false);
  props.ref = useMemo(() => {
    let release: (() => void) | undefined;
    const disconnect = () => {
      anchor.current = null;
      release?.();
      release = undefined;
    };
    return composeRefs(
      trigger,
      (node) => {
        if (!node) return disconnect();
        anchor.current = () => {
          used.current = true;
          release ??= composeRefs(ref)(node);
        };
        if (used.current) anchor.current();
        return disconnect;
      },
      ownRef
    );
  }, [ref, ownRef, trigger, anchor]);
  return cloneElement(control, props);
}

/** Several refs as one, keeping a React 19 callback ref's cleanup. */
function composeRefs(...refs: (Ref<HTMLElement> | undefined)[]) {
  return (node: HTMLElement | null) => {
    const cleanups = refs.map((r) => {
      if (typeof r === 'function') {
        const cleanup = r(node);
        return typeof cleanup === 'function' ? cleanup : () => r(null);
      }
      if (r) r.current = node;
      return () => {
        if (r) r.current = null;
      };
    });
    return () => cleanups.forEach((c) => c());
  };
}
