import { isImeComposing } from '../lib/ime';
import { oneLine } from '../lib/one-line';
import { shortcutLabel } from '../lib/shortcut-keys';
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  type TextareaHTMLAttributes
} from 'react';
import type { ContentLanguage } from '../lib/content-language';
import { ContentLanguageContext } from '../lib/content-language-context';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { createPortal, flushSync } from 'react-dom';
import { Check, ChevronDown, ChevronRight, ChevronUp, CircleAlert, CircleCheck, Info, Pencil, X } from 'lucide-react';
import {
  aiActivity,
  api,
  applyHeld,
  commitDraft,
  copyTextAction,
  discardHeld,
  discardUnsent,
  dismissToast,
  editRunStatus,
  markDraft,
  saveHeldNow,
  StoreViewContext,
  toast,
  undoAvailable,
  useStore,
  type HeldEdit,
  type PendingEdit,
  type UnsentCard
} from '../store';
import { useTransitionAnnouncement } from '../lib/announce';
import {
  afterLanding,
  appliesLanded,
  isLeaving,
  isSettling,
  registerUnsent,
  reportRefused,
  retainRefused,
  retainedField,
  type Refocusable
} from '../lib/pending';
import { usePanelReveal } from '../lib/hideable';
import { holdsCredential, unkeptKey } from '@shared/draft-copies';
import { fieldLabel } from '../lib/edit-label';
import { heldHeading, heldPrompt, type HeldAction } from '@shared/held';
import {
  dropKeptDraft,
  goneReport,
  grouped as groupedCount,
  keepDraft,
  keptDraft,
  keptDraftKey,
  keptField,
  keptOnLeave,
  keptRefusal,
  limitNote,
  notSentReport,
  tooLongReport,
  unsavedReport
} from '../lib/kept-drafts';
import {
  dropDraftCopy,
  dropDraftCopyLater,
  keepDraftCopy,
  onDraftCopiesChange,
  orphanDraftCopy,
  recoveredDraftCopy,
  returnDraftCopy,
  reviewDraftCopy,
  settleDraftCopy,
  takeDraftCopy,
  type CopyCard,
  type CopyState
} from '../lib/draft-copies';
import { useDraftCopyCards } from '../lib/draft-recovery';
import { runPhase } from '../lib/savestate';
import { useEditorDirection } from '../lib/i18n';
import { ltrPath } from '../lib/ltr-path';
import { rowStep } from '../lib/row-keys';
import { POST_SAVE_DELAY, POST_SAVE_MAX_WAIT } from '../lib/post-draft';
import type { ProjectSnapshot } from '@shared/api';
import type { PropSchema } from '@shared/types';
import { isEmptyPropValue, requiredHint } from '@shared/required';
import { HostThemeOffers } from './HostThemeOffer';
import { JoinRequests } from './JoinRequests';
import { dismissTooltip, quietFocus, Tooltip } from './Tooltip';
import type { ShortcutId } from '../lib/shortcut-reference';
// The house disclosure, in a module of its own so the failure screens can use it without the store.
export { Disclosure, DisclosureMark } from './Disclosure';

// Editable content counts (the code editor's text area is one), so Tab order and wrapping inside a dialog see it.
const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/** Whether an element is on screen and can take focus: rendered and visible (not in a hidden panel), enabled,
 *  and not inert. */
const reachable = (n: HTMLElement) =>
  n.offsetParent !== null && !n.closest('[inert]') && !n.matches(':disabled') && getComputedStyle(n).visibility !== 'hidden';
/** The Tab stops inside `root` (within `scope` when given): focusable, on screen and not left out of the Tab
 *  order, so a roving group (radios, tabs) counts once, at its current option. */
const tabStops = (root: HTMLElement, scope?: string) =>
  [...root.querySelectorAll<HTMLElement>(scope ? `${scope} :is(${FOCUSABLE})` : FOCUSABLE)].filter((n) => n.tabIndex >= 0 && reachable(n));

/** The notices' dismiss buttons. They sit outside every dialog, and stay in its Tab order so a notice can be
 *  dismissed from the keyboard while it is open. */
const dismissStops = () => [...document.querySelectorAll<HTMLElement>('.toasts .toast-dismiss')].filter(reachable);

/** Dialogs currently open, innermost last; global shortcuts stay out of the way while any is open. */
export const openDialogs: HTMLElement[] = [];
const dialogWatchers = new Set<() => void>();
const dialogsChanged = () => dialogWatchers.forEach((fn) => fn());
/** Calls `fn` whenever a dialog opens or closes; returns what stops it. */
export const watchDialogs = (fn: () => void) => {
  dialogWatchers.add(fn);
  return () => void dialogWatchers.delete(fn);
};
/** When a dialog's action last took the author elsewhere with focus to follow (claimDialogFocus), by performance.now(). */
let focusClaimedAt = -Infinity;
/** How long a claim holds: the dialog closes in the same update as the action, and its focus is restored a frame on. */
const CLAIM_MS = 1000;

/**
 * Said by an action in a dialog that closes it to take the author somewhere that takes focus itself (an Inspector
 * field, say): the dialog closing then leaves focus alone rather than returning it to what opened the dialog, which
 * would take it away again, or land there for good when the place is slow to show. True when a dialog is open.
 */
export function claimDialogFocus(): boolean {
  if (!openDialogs.length) return false;
  focusClaimedAt = performance.now();
  return true;
}

/** Whether focus was claimed by a dialog's action just now (claimDialogFocus). */
export const dialogFocusClaimed = () => performance.now() - focusClaimedAt < CLAIM_MS;

/** Whether any dialog is open, kept current as dialogs open and close. */
export const useDialogOpen = () => useSyncExternalStore(watchDialogs, () => openDialogs.length > 0);

/** What a dialog opening now returns focus to when it closes: what has the focus, or what opened the menu it is in. */
export function dialogOpener(): HTMLElement {
  const a = (document.activeElement as HTMLElement | null) ?? document.body;
  // Opened from a menu item: return to what opened the menu, since the item is about to disappear.
  return a.closest('[role="menu"]') ? (menuReturn.target ?? a) : a;
}

/**
 * Keyboard model shared by every dialog (WAI-ARIA APG dialog pattern). Dialogs render in a portal and the
 * app root is made inert while any is open, so nothing behind can be reached. Focus moves inside on open
 * (explicit autofocus, else the first control in the body, else the footer's first action), Tab and
 * Shift+Tab stay inside (and on the notices' dismiss buttons, which come after its last control), Escape
 * closes (unless a control inside already handled it), and focus returns to whatever opened the dialog. Attach the returned handler as the dialog's onKeyDown.
 */
export function useDialogFocus(ref: React.RefObject<HTMLElement | null>, onClose: () => void, opener?: HTMLElement | null) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Captured during render, before any autofocus inside the dialog moves focus; or given, for a dialog that replaces
  // the skeleton that stood for it (DialogHandoff), which has had the focus since.
  const openerRef = useRef<HTMLElement | null>(null);
  if (openerRef.current === null && typeof document !== 'undefined') openerRef.current = opener ?? dialogOpener();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const opener = openerRef.current;
    // If the opener is gone when the dialog closes (the panel re-rendered, say after connecting AI), focus
    // lands in the same panel instead of jumping across the window.
    const region = opener?.closest<HTMLElement>('[role="tabpanel"], .side-panel-view, .toolbar') ?? null;
    // Opened from the AI column, which can go while the dialog is open (AI features turned off, #3385): focus then goes
    // to the right rail's button for the panel in its place.
    const fromAi = !!opener?.closest('#editor-ai');
    openDialogs.push(el);
    // What was pointed at before is not what the person is at now, a notice's button included, which stays live (#6037).
    dismissTooltip();
    // A claim made for another dialog's closing is not this one's.
    focusClaimedAt = -Infinity;
    const root = document.getElementById('root');
    if (root && !root.contains(el)) root.inert = true;
    // Only the top dialog is live: the one below (and toasts) wait until it closes.
    const below = openDialogs[openDialogs.length - 2]?.closest<HTMLElement>('.overlay-backdrop');
    if (below) below.inert = true;
    document.body.classList.add('dialog-open');
    dialogsChanged();
    if (!el.contains(document.activeElement)) {
      const asked = [...el.querySelectorAll<HTMLElement>('[data-autofocus]')].find(reachable);
      const first = asked ?? tabStops(el, '.modal-body')[0] ?? tabStops(el, '.modal-foot')[0] ?? el;
      // The app puts focus here, not the person: a tooltip over the first control would take the first Escape.
      quietFocus(first);
      // A control that refused focus leaves it on the dialog itself, never outside it.
      if (!el.contains(document.activeElement)) el.focus();
    }
    // If focus falls out of the dialog (a button inside disabled or unmounted itself), keys still belong
    // to the dialog: Escape closes it and Tab brings focus back in.
    const stray = (e: KeyboardEvent) => {
      // A menu opened from the dialog (portalled outside it) handles its own keys, and so does an input method.
      if (e.defaultPrevented || openMenus.count || openDialogs[openDialogs.length - 1] !== el || el.contains(e.target as Node)) return;
      if (e.isComposing || e.keyCode === 229) return;
      // Holding Escape on a field that has just let go of focus is still one press.
      if (e.key === 'Escape') (e.preventDefault(), !e.repeat && closeRef.current());
      else if (e.key === 'Tab') {
        e.preventDefault();
        const stops = tabStops(el);
        const cycle = [...stops, ...dismissStops()];
        const at = cycle.indexOf(e.target as HTMLElement);
        // From a notice, on to the next stop; from anywhere else, back in, in the direction pressed (the dialog
        // itself when it has no stops left).
        const next =
          at < 0 ? (e.shiftKey ? stops[stops.length - 1] : stops[0]) : cycle[(at + (e.shiftKey ? -1 : 1) + cycle.length) % cycle.length];
        (next ?? el).focus();
      }
    };
    window.addEventListener('keydown', stray);
    return () => {
      window.removeEventListener('keydown', stray);
      openDialogs.splice(openDialogs.indexOf(el), 1);
      if (root && !openDialogs.length) root.inert = false;
      if (below) below.inert = false;
      if (!openDialogs.length) document.body.classList.remove('dialog-open');
      dialogsChanged();
      const visible = (n: HTMLElement | null) => !!n && document.contains(n) && reachable(n);
      const inRegion =
        region && document.contains(region)
          ? [...region.querySelectorAll<HTMLElement>('textarea, input, [tabindex="0"], button:not([disabled])')].find(visible)
          : undefined;
      const rail = fromAi
        ? [
            ...document.querySelectorAll<HTMLElement>('.rail-right [data-rail][aria-pressed="true"], .rail-right [data-rail][tabindex="0"]')
          ].find(visible)
        : undefined;
      const back =
        visible(opener) && !opener!.closest('[role="menu"]')
          ? opener
          : (inRegion ??
            rail ??
            [...document.querySelectorAll<HTMLElement>('[role="treeitem"][tabindex="0"], [role="option"][aria-selected="true"]')].find(
              visible
            ) ??
            null);
      // Closed by an action that takes focus where it led (claimDialogFocus): that place moves it.
      if (dialogFocusClaimed()) return;
      // Only restore when focus has nowhere better to be (a dialog action may have focused something new), or is
      // still on a notice it went to from this dialog.
      requestAnimationFrame(() => {
        const at = document.activeElement;
        if (!at || at === document.body || at.closest('.toast-dismiss')) back && quietFocus(back);
      });
    };
  }, [ref]);
  return (e: React.KeyboardEvent) => {
    const el = ref.current;
    if (!el || openDialogs[openDialogs.length - 1] !== el || e.defaultPrevented) return;
    if (e.key === 'Escape') {
      if (isImeComposing(e)) return;
      e.preventDefault();
      e.stopPropagation();
      // Holding Escape is one press: what it did (a job called off, say) is not followed by the dialog closing too.
      if (!e.repeat) closeRef.current();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = tabStops(el);
    const notices = dismissStops();
    if (!items.length && !notices.length) return e.preventDefault();
    const i = items.indexOf(document.activeElement as HTMLElement);
    const outside = i === -1 && (document.activeElement === el || !el.contains(document.activeElement));
    if (e.shiftKey && ((items.length > 0 && i === 0) || outside))
      (e.preventDefault(), (notices[notices.length - 1] ?? items[items.length - 1]).focus());
    // Focus on a programmatically focusable element (tabindex -1, such as a result region) tabs on natively.
    else if (!e.shiftKey && ((items.length > 0 && i === items.length - 1) || outside))
      (e.preventDefault(), (outside ? (items[0] ?? notices[0]) : (notices[0] ?? items[0])).focus());
  };
}

/**
 * The one dialog shell. `footer` holds the actions: the dismiss-only action is always a secondary "Close".
 * The title icon is quiet (--text-2) unless the dialog gives it a meaning hue. A press on the backdrop closes
 * it, except with `dismissOnBackdrop={false}`: a dialog over work in progress, whose close would cancel that
 * work, ends only by its own buttons, Escape, or the close button. While `busy`, Escape does nothing, unless
 * `onBusyEscape` says what it does instead: call the work off, leaving the dialog open (a website export, #1891).
 * `closeLabel` names the close button when closing does more than close (New project's setup: "Cancel setup").
 */
/**
 * Set around a dialog whose code loaded while its skeleton showed (lib/deferred.tsx), to what opened the skeleton: the
 * dialog takes the skeleton's place without an entrance of its own, and returns focus there when it closes. A dialog
 * never passes it on to one it opens.
 */
export const DialogHandoff = createContext<HTMLElement | null>(null);

export function Modal({
  title,
  icon,
  onClose,
  children,
  footer,
  wide,
  describedBy,
  busy,
  onBusyEscape,
  dismissOnBackdrop = true,
  actions,
  closeLabel = 'Close',
  opener,
  subtitle
}: {
  title: ReactNode;
  /** A quiet line under the title saying what the dialog is about (a collection's entries and address); it describes the dialog. */
  subtitle?: ReactNode;
  icon?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  describedBy?: string;
  busy?: boolean;
  onBusyEscape?: () => void;
  dismissOnBackdrop?: boolean;
  /** Controls in the header, before Close (the code workspace's toolbar). */ actions?: ReactNode;
  closeLabel?: string;
  /** What focus goes back to, when it was captured as the dialog was asked for (after which focus may have moved, as a menu closing moves it): otherwise what has focus as it opens. */ opener?: HTMLElement | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // While busy (creating a project, opening a trusted one), only the dialog's own buttons can end it.
  const close = () => !busy && onClose();
  const handoff = useContext(DialogHandoff);
  // Escape closes the dialog, whatever step it shows: a dialog that changes its content in place is still one dialog.
  const onKeyDown = useDialogFocus(ref, () => (busy ? onBusyEscape?.() : onClose()), handoff ?? opener);
  // A dialog is on screen whatever opened it: one opened from a hidden panel (lib/hideable) still reads the store as
  // it is now.
  return createPortal(
    <StoreViewContext.Provider value={null}>
      <DialogHandoff.Provider value={null}>
        <div
          className={`overlay-backdrop${handoff ? ' settled' : ''}`}
          onMouseDown={(e) => dismissOnBackdrop && e.target === e.currentTarget && close()}
        >
          <div
            ref={ref}
            tabIndex={-1}
            className={`modal${wide ? ' wide' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={[subtitle ? `${titleId}-sub` : '', describedBy ?? ''].filter(Boolean).join(' ') || undefined}
            onKeyDown={onKeyDown}
          >
            <div className="modal-head">
              {icon}
              {subtitle ? (
                <div className="grow modal-titles">
                  <h2 id={titleId}>{title}</h2>
                  <p className="modal-subtitle" id={`${titleId}-sub`}>
                    {subtitle}
                  </p>
                </div>
              ) : (
                <h2 className="grow" id={titleId}>
                  {title}
                </h2>
              )}
              {actions}
              <Tooltip label={busy ? undefined : closeLabel}>
                <button className="icon-btn" onClick={close} disabled={busy} aria-label={closeLabel}>
                  <X />
                </button>
              </Tooltip>
            </div>
            {/* Scrolled, the dialog is marked so its header draws a rule over the content that has gone under it. */}
            <div className="modal-body" onScroll={(e) => ref.current?.toggleAttribute('data-scrolled', e.currentTarget.scrollTop > 0)}>
              {children}
            </div>
            {footer && <div className="modal-foot">{footer}</div>}
          </div>
        </div>
      </DialogHandoff.Provider>
    </StoreViewContext.Provider>,
    document.body
  );
}

/**
 * One row of a popup menu. A row is one of four kinds, and each looks and behaves as what it is:
 * - an action (`onSelect`): highlighted under the pointer and the arrow keys, chosen with Enter or a click;
 * - a refused action (`disabled`): still in the arrow order so it can be found and read, drawn unavailable, and
 *   saying why in `description` (the one place an unavailable row is allowed: a command the author can't use now);
 * - an information row (`info`): a fact that is not a command (who is watching, where a component is used). It
 *   reads in quiet ink with no icon (a row with an icon is always one that can be chosen), takes no highlight, is
 *   passed over by the arrows and type-ahead, and is read out, after its group's heading, as the menu's description;
 * - a `heading` or a `separator`.
 */
export interface MenuItem {
  /** Keeps the row's identity while the menu is open and its items change (a person in a roster), so the row
   *  the pointer or focus is on stays the same row. Defaults to the row's label (a heading's text, a separator's place
   *  among separators), so rows added above a fixed command leave it where it is; set it for a row whose label
   *  changes while the menu is up. */
  id?: string;
  label?: string;
  icon?: ReactNode;
  shortcut?: string;
  hint?: string;
  /** The language of a label the author wrote (a page's title), so it keeps its own order among the editor's words. */
  labelLanguage?: ContentLanguage;
  /** For a hint that is an address: it reads left to right however the editor does. */
  hintDir?: 'ltr';
  /** A second, quieter line under the label that says what the item means, or why a refused action is refused. */
  description?: string;
  /** A row that states a fact rather than offering an action (see above); its `icon` is not drawn. */
  info?: boolean;
  /** The item's full accessible name, when its visible words are shorter. */
  ariaLabel?: string;
  /** A radio choice: the run of neighbouring items with `checked` set is one group, and one of them is chosen. */
  checked?: boolean;
  /** With `checked`, an independent on/off item (menuitemcheckbox) instead: any number of them can be on. */
  toggle?: boolean;
  /** Run when the item is chosen. A command whose focus afterwards depends on whether a key or the pointer chose it
   *  reads `lastInputWasKey()` here: that can differ from how the menu was opened. */
  onSelect?: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** Opens a page in the browser: the one kind of item with the hand (primitives.css, the link rule). */
  external?: boolean;
  /** Drawn quieter, for an item that is offered but not ready (a provider still to be set up); it can still be chosen. */
  muted?: boolean;
  /** A neutral badge after the label: what the item is (the default), not a choice. Put it in `ariaLabel` too. */
  badge?: string;
  /** A dot after the label: the choice already holds something of its own (a size, state or container width of the
   *  Style section's with changes there), as its option in a tray would carry. Put it in `ariaLabel` too. */
  marked?: boolean;
  /** The step the item takes, in link ink at its end, for an item that goes somewhere to finish (Add key, Set up). */
  action?: string;
  separator?: boolean;
  heading?: string;
  /** Rows that open beside this one (View as's roles): the row shows its name, and its current value in `label` or `hint`,
   *  with a mark pointing where they open; they are drawn and chosen as the menu's own rows are. */
  submenu?: MenuItem[];
  /** With `heading`, a long one wraps instead of being cut: for a heading that names something shown cut short elsewhere.
   *  With `description`, the item's label wraps too: for a label that is a path whose end matters (a problems list). */
  wrap?: boolean;
}

/** Number of popup menus open; global editor shortcuts stay out of the way while one is. */
let menusOpen = 0;
const menuWatchers = new Set<() => void>();
/** How many menus and popovers hold the keyboard now. */
export const openMenus = {
  get count() {
    return menusOpen;
  },
  set count(n: number) {
    menusOpen = n;
    for (const fn of menuWatchers) fn();
  }
};
/** Call `fn` whenever a menu or popover opens or closes. Returns what stops it. */
export function watchMenus(fn: () => void): () => void {
  menuWatchers.add(fn);
  return () => void menuWatchers.delete(fn);
}
/** The trigger of the most recently used menu, so a dialog opened from a menu item can return focus to it. */
const menuReturn: { target: HTMLElement | null } = { target: null };
const ITEM = '[role^="menuitem"]:not([data-disabled], [aria-disabled="true"])';

/** Whether the last input was a key. A keyboard-opened menu lands on its first item (its last for
 *  `focusLast`); a pointer-opened one focuses the menu itself and waits for the arrow keys, so a click never
 *  shows a highlight the pointer did not make. Tracked here rather than by Radix, because the menu mounts
 *  after the key that opened it. */
let keyboardInput = false;
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', () => (keyboardInput = true), true);
  window.addEventListener('pointerdown', () => (keyboardInput = false), true);
}
/** Pointer input this window cannot see (a click in the page preview frame) reported by whoever saw it. */
export function notePointerInput() {
  keyboardInput = false;
}
/**
 * Whether the last press was a key rather than the pointer: read in a menu item's `onSelect`, it is how that item was
 * chosen (Enter or Space, or a click), which can differ from how its menu was opened.
 */
export function lastInputWasKey(): boolean {
  return keyboardInput;
}

type Box = { left: number; top: number; width: number; height: number };
const boxOf = (el: HTMLElement): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

/**
 * Popup menu, built on Radix DropdownMenu (WAI-ARIA APG menu pattern). It opens at a point (right-click) or
 * against a trigger, flipping and shifting to stay 8px inside the window (from a button in the sidebar, 8px inside
 * the sidebar's left edge, clear of the rail). A keyboard-opened menu focuses
 * its first available item (its last with `focusLast`); Up/Down wrap, Home/End jump, letters jump by label,
 * Enter/Space choose, Escape or Tab close. Refused actions are reached by the arrows but do nothing; information rows
 * are passed by (MenuItem says which is which). It is
 * modal, so the first press outside (in the page preview too) only closes it. Focus returns to the trigger (else whatever had focus when it opened) unless an action
 * moved it somewhere, such as into a dialog.
 */
export function Menu({
  x,
  y,
  items: source,
  onClose,
  label,
  alignEnd,
  returnTo,
  trigger,
  focusLast,
  above,
  beside,
  portalOwner
}: {
  x: number;
  y: number;
  items: MenuItems;
  onClose: () => void;
  label?: string;
  alignEnd?: boolean;
  returnTo?: MenuReturn;
  trigger?: HTMLElement;
  focusLast?: boolean;
  above?: boolean;
  beside?: boolean;
  portalOwner?: string;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const idBase = useId();
  // Its submenus open, and its arrow keys move, the way the editor reads (#4564).
  const direction = useEditorDirection();
  // Who gets focus back when the menu closes: the trigger, else whatever had focus when it opened.
  const opener = useRef<HTMLElement | null>(
    (typeof returnTo === 'function' ? trigger : returnTo) ?? (document.activeElement as HTMLElement | null)
  );
  const returning = useRef(returnTo);
  returning.current = returnTo;
  // If an action removes the opener (Delete removes the chip), focus stays in the same region instead.
  const region = useRef<HTMLElement | null>(
    opener.current?.closest<HTMLElement>('.canvas, [role="tabpanel"], .side-panel-view, .toolbar, [role="dialog"]') ?? null
  );
  /** Set when Tab closed the menu: focus then continues from the opener in that direction (APG menu). */
  const tabbed = useRef<0 | 1 | -1>(0);
  const [anchor, setAnchor] = useState<Box>(() => (trigger ? boxOf(trigger) : { left: x, top: y, width: 0, height: 0 }));
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Read on every render, so a menu showing live state (who is where) says what is true now, not when it opened.
  const items = typeof source === 'function' ? source() : source;
  const radios = items.some((it) => it.checked !== undefined);
  // One leading slot holds an item's icon or its check, so every label starts in the same column.
  const lead = radios || items.some((it) => it.icon && !it.info);
  useEffect(() => {
    if (!keyboardInput) return;
    requestAnimationFrame(() => {
      const list = [...(contentRef.current?.querySelectorAll<HTMLElement>(ITEM) ?? [])];
      (focusLast ? list[list.length - 1] : list[0])?.focus();
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A live menu can lose the row that had focus (an action that became a fact): focus stays in the menu, on nothing,
  // so the next arrow key is a deliberate one rather than landing wherever the browser put focus.
  useLayoutEffect(() => {
    const c = contentRef.current;
    if (c && (!document.activeElement || document.activeElement === document.body)) c.focus({ preventScroll: true });
  });
  // The layout can move the trigger under an open menu (a row above it gets shorter): the menu goes with it.
  useLayoutEffect(() => {
    // Not a trigger a layout change has stopped drawing: it has no place to follow.
    if (!trigger?.isConnected || !trigger.getClientRects().length) return;
    const at = boxOf(trigger);
    if (Math.abs(at.left - anchor.left) > 0.5 || Math.abs(at.top - anchor.top) > 0.5) setAnchor(at);
  });
  // A live menu whose rows have all gone (what it was about was deleted), or whose button has left the page or turned
  // read-only under it (someone else in a live session edits what it is about now, #4647), closes.
  useLayoutEffect(() => {
    if (!items.length || (trigger && (!trigger.isConnected || trigger.closest('[inert]')))) closeRef.current();
  });
  useEffect(() => {
    openMenus.count++;
    const close = () => closeRef.current();
    // Follow a trigger that moves with the layout; close if it goes away.
    const follow = () => (trigger ? (trigger.isConnected ? setAnchor(boxOf(trigger)) : close()) : undefined);
    window.addEventListener('blur', close);
    window.addEventListener('resize', follow);
    return () => {
      openMenus.count--;
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', follow);
      const dir = tabbed.current;
      setTimeout(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        const o = typeof returning.current === 'function' ? returning.current() : opener.current;
        // Not to an opener a layout change has stopped drawing (a toolbar control a narrow window lets go), or one turned
        // read-only (someone else in a live session took over what it was about, #4647).
        const back = o && o.isConnected && o.getClientRects().length > 0 && !o.closest('[inert]') ? o : fallbackIn(region.current);
        // Back where the person was: their button's tooltip has nothing new to say (components/Tooltip).
        if (back) quietFocus(back, { preventScroll: true });
        if (dir && back) stepTab(back, dir);
      }, 0);
    };
  }, [trigger]);
  /** Each row's key in one list of rows (the menu's own, or a submenu's). */
  const keysOf = (list: MenuItem[]) => {
    const seen = new Map<string, number>();
    return list.map((it) => {
      const base = it.id ?? (it.separator ? 'sep' : it.heading ? `h:${it.heading}` : `r:${it.label ?? ''}`);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      return n ? `${base}#${n}` : base;
    });
  };
  // Element ids are by position (a key may hold spaces, which an id list would split); both ends move together. A
  // submenu's rows take a scope of their own, so its ids never collide with the menu's.
  const infoId = (scope: string, i: number) => `${idBase}${scope}-i${i}`;
  const headId = (scope: string, i: number) => `${idBase}${scope}-h${i}`;
  // The menu's description is its facts, each after the heading of its group (once), so "Needed by …" is heard as
  // what it is under "Not placed anywhere".
  const described = (() => {
    const ids: string[] = [];
    let head: string | null = null;
    items.forEach((it, i) => {
      if (it.separator) head = null;
      else if (it.heading) head = headId('', i);
      else if (it.info) {
        if (head) (ids.push(head), (head = null));
        ids.push(infoId('', i));
      }
    });
    return ids.join(' ');
  })();
  // A menu whose rows change while it is open only ever widens, so rows never shift sideways under the pointer.
  const widest = useRef(0);
  useLayoutEffect(() => {
    const c = contentRef.current;
    if (!c || !c.offsetWidth) return;
    widest.current = Math.max(widest.current, c.offsetWidth);
    c.style.minWidth = `${widest.current}px`;
  });
  const choose = (it: MenuItem) => {
    menuReturn.target = opener.current;
    it.onSelect?.();
  };
  /** One list of rows, the menu's own (scope '') or a submenu's, in their groups. */
  const rows = (list: MenuItem[], scope: string): ReactNode[] => {
    const keys = keysOf(list);
    // One leading slot holds an item's icon or its check, so every label starts in the same column.
    const listLead = list.some((it) => it.checked !== undefined || (it.icon && !it.info));
    const body = list.map((it, i) =>
      it.separator ? (
        <DropdownMenu.Separator key={keys[i]} className="menu-sep" />
      ) : it.heading ? (
        <DropdownMenu.Label key={keys[i]} id={headId(scope, i)} className={`menu-label${it.wrap ? ' wrap' : ''}`}>
          {it.heading}
          <span className="sr-only">.</span>
        </DropdownMenu.Label>
      ) : it.info ? (
        // Not a menu item: nothing to choose, so the arrows and type-ahead pass it by. Its words reach a screen reader
        // through the menu's description (below), as the facts of the menu rather than as a dimmed command, and stay
        // readable as text for a reader that does not speak a menu's description.
        <div key={keys[i]} id={infoId(scope, i)} className="menu-info">
          {listLead && <span className="menu-lead" />}
          <span className="menu-info-text">
            <span className="grow">{it.label}</span>
            {it.hint && (
              <span className="hint">
                <span className="sr-only">, </span>
                {it.hint}
              </span>
            )}
          </span>
          <span className="sr-only">.</span>
        </div>
      ) : it.submenu ? (
        // A row that opens more rows beside it (APG menu: a menuitem with aria-haspopup, opened by the pointer, Enter, Space
        // or the arrow that points the way the editor reads, and closed by the other arrow), its rows drawn as the menu's.
        <DropdownMenu.Sub key={keys[i]}>
          <DropdownMenu.SubTrigger className="menu-item menu-sub-trigger" textValue={it.label} aria-label={it.ariaLabel}>
            {listLead && <span className="menu-lead">{it.icon}</span>}
            <span className="grow">{it.label}</span>
            {it.hint && <span className="hint">{it.hint}</span>}
            <span className="menu-trail menu-sub-mark" aria-hidden="true">
              <ChevronRight />
            </span>
          </DropdownMenu.SubTrigger>
          <DropdownMenu.Portal>
            <DropdownMenu.SubContent
              className={`menu${it.submenu.some((r) => r.checked !== undefined || (r.icon && !r.info)) ? ' has-lead' : ''}`}
              data-menu-owner={portalOwner}
              aria-label={it.ariaLabel ?? it.label}
              sideOffset={2}
              alignOffset={-5}
              collisionPadding={8}
              loop
            >
              {rows(it.submenu, `${scope}s${i}`)}
            </DropdownMenu.SubContent>
          </DropdownMenu.Portal>
        </DropdownMenu.Sub>
      ) : (
        (() => {
          const toggle = it.checked !== undefined && !!it.toggle;
          const radio = it.checked !== undefined && !toggle;
          const indicator = (
            <DropdownMenu.ItemIndicator className="check">
              <Check />
            </DropdownMenu.ItemIndicator>
          );
          // An unavailable item stays in the arrow-key order (APG menu: disabled items are focusable, so the
          // author can find what exists), but choosing it does nothing and leaves the menu open.
          const props = {
            className: `menu-item${it.danger ? ' danger' : ''}${it.muted ? ' muted' : ''}${it.description ? ` described${it.wrap ? ' wrap' : ''}` : ''}`,
            'aria-disabled': it.disabled || undefined,
            'data-external-link': it.external || undefined,
            'aria-label': it.ariaLabel,
            'aria-describedby': it.ariaLabel && it.description ? `${idBase}${scope}-d${i}` : undefined,
            textValue: it.label,
            onSelect: (e: Event) => (it.disabled ? e.preventDefault() : choose(it))
          };
          const key = keys[i];
          const inner = (
            <>
              {listLead && <span className="menu-lead">{it.icon ?? (radio || toggle ? indicator : null)}</span>}
              {it.description ? (
                <span className="grow menu-text">
                  <span>
                    {it.label}
                    {it.marked && <span className="menu-dot" aria-hidden="true" />}
                    {it.badge && <span className="badge menu-badge">{it.badge}</span>}
                  </span>
                  {/* A described row's shortcut sits on its label's line, so the line under them runs the row's width. */}
                  {it.shortcut && <span className="kbd">{shortcutLabel(it.shortcut, api.platform)}</span>}
                  <span className="menu-desc" id={`${idBase}${scope}-d${i}`}>
                    {it.description}
                  </span>
                </span>
              ) : (
                <span className="grow">
                  {it.labelLanguage ? (
                    <bdi className="directed-title" lang={it.labelLanguage.lang} dir={it.labelLanguage.dir}>
                      {it.label}
                    </bdi>
                  ) : (
                    it.label
                  )}
                  {it.marked && <span className="menu-dot" aria-hidden="true" />}
                </span>
              )}
              {it.badge && !it.description && <span className="badge menu-badge">{it.badge}</span>}
              {it.hint && (
                <span className="hint" dir={it.hintDir}>
                  {it.hintDir ? ltrPath(it.hint) : it.hint}
                </span>
              )}
              {it.action && <span className="menu-action">{it.action}</span>}
              {/* Written the Mac way (⌘D, ⌫) and named as this platform names the keys. */}
              {it.shortcut && !it.description && <span className="kbd">{shortcutLabel(it.shortcut, api.platform)}</span>}
              {(radio || toggle) && it.icon && <span className="menu-trail">{indicator}</span>}
            </>
          );
          return toggle ? (
            <DropdownMenu.CheckboxItem key={key} checked={!!it.checked} {...props}>
              {inner}
            </DropdownMenu.CheckboxItem>
          ) : radio ? (
            <DropdownMenu.RadioItem key={key} value={String(i)} {...props}>
              {inner}
            </DropdownMenu.RadioItem>
          ) : (
            <DropdownMenu.Item key={key} {...props}>
              {inner}
            </DropdownMenu.Item>
          );
        })()
      )
    );
    return headedGroups(list, body, keys, (i) => headId(scope, i));
  };
  // A sidebar menu is wider than the room beside its button: it shifts out over the canvas, never over the rail.
  const sidebar = trigger?.closest('.side-panel')?.getBoundingClientRect();
  return (
    <DropdownMenu.Root open modal dir={direction} onOpenChange={(o) => !o && closeRef.current()}>
      {createPortal(
        <DropdownMenu.Trigger asChild>
          <span
            className="menu-anchor"
            aria-hidden="true"
            tabIndex={-1}
            style={{ left: anchor.left, top: anchor.top, width: anchor.width, height: anchor.height }}
          />
        </DropdownMenu.Trigger>,
        document.body
      )}
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          ref={contentRef}
          className={`menu${lead ? ' has-lead' : ''}`}
          data-menu-owner={portalOwner}
          // Named by its label, not by the hidden anchor Radix would otherwise point at; described by its facts.
          aria-label={label}
          aria-labelledby={undefined}
          aria-describedby={described || undefined}
          // Beside: past the sidebar's edge, level with what opened it, using the window's height (a row's menu). The sidebar
          // is at the window's right as the editor reads right to left, so the menu opens to its left (#4564).
          side={beside ? (direction === 'rtl' ? 'left' : 'right') : above ? 'top' : 'bottom'}
          align={alignEnd && !beside ? 'end' : 'start'}
          sideOffset={
            beside && trigger && sidebar
              ? Math.max(4, direction === 'rtl' ? anchor.left - sidebar.left + 6 : sidebar.right + 6 - anchor.left - anchor.width)
              : trigger
                ? 4
                : 0
          }
          collisionPadding={
            direction === 'rtl'
              ? { top: 8, right: (sidebar ? innerWidth - sidebar.right : 0) + 8, bottom: 8, left: 8 }
              : { top: 8, right: 8, bottom: 8, left: (sidebar?.left ?? 0) + 8 }
          }
          loop
          // Focus goes back to the opener in the cleanup above, and only when nothing else claimed it.
          onCloseAutoFocus={(e) => e.preventDefault()}
          // Keys used by the menu stay in the menu: the menu closes before the event would reach the editor's
          // shortcuts, so without this Escape would also deselect and Enter would act on the page.
          onEscapeKeyDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key !== 'Tab') return;
            e.preventDefault();
            tabbed.current = e.shiftKey ? -1 : 1;
            closeRef.current();
          }}
        >
          {rows(items, '')}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * A heading and the items under it, up to the next heading or separator, as one group the heading names, so a screen
 * reader moving from item to item hears what the group is about ("Every conversation in this project") and not only
 * the item's own words. A heading with no items under it, and items under no heading, stay as they are.
 */
function headedGroups(items: MenuItem[], body: ReactNode[], keys: string[], headId: (i: number) => string): ReactNode[] {
  const out: ReactNode[] = [];
  for (let i = 0; i < items.length;) {
    const start = i;
    if (!items[i].heading) {
      while (i < items.length && !items[i].heading) i++;
      out.push(...radioRuns(items, body, keys, start, i));
      continue;
    }
    i++;
    while (i < items.length && !items[i].heading && !items[i].separator) i++;
    const chosen = items.slice(start + 1, i).some((it) => !it.info);
    if (!chosen) {
      out.push(...body.slice(start, i));
      continue;
    }
    out.push(
      <DropdownMenu.Group key={`group-${keys[start]}`} aria-labelledby={headId(start)}>
        {body[start]}
        {radioRuns(items, body, keys, start + 1, i)}
      </DropdownMenu.Group>
    );
  }
  return out;
}

/** Wrap each run of consecutive radio items in its own radio group, each with its own chosen item; everything else
 *  (a toggle included) stays a plain item. Only the items from `from` up to `to` are taken. */
function radioRuns(items: MenuItem[], body: ReactNode[], keys: string[], from = 0, to = items.length): ReactNode[] {
  const out: ReactNode[] = [];
  for (let i = from; i < to;) {
    if (items[i].checked === undefined || items[i].toggle) {
      out.push(body[i]);
      i++;
      continue;
    }
    const start = i;
    while (i < to && items[i].checked !== undefined && !items[i].toggle) i++;
    const checked = items.findIndex((it, j) => j >= start && j < i && it.checked);
    out.push(
      // Keyed by its first row, so a row added above it (a live menu) leaves the group, and focus in it, in place.
      <DropdownMenu.RadioGroup key={`radio-${keys[start]}`} value={checked < 0 ? '' : String(checked)}>
        {body.slice(start, i)}
      </DropdownMenu.RadioGroup>
    );
  }
  return out;
}

const visibleEl = (n: HTMLElement) => n.isConnected && n.offsetParent !== null;
/** The first thing to focus in a region whose own control went away: itself if it takes focus, else its first control. */
function fallbackIn(region: HTMLElement | null): HTMLElement | null {
  if (!region || !region.isConnected) return null;
  if (region.tabIndex >= 0 || region.hasAttribute('tabindex')) return region;
  return [...region.querySelectorAll<HTMLElement>(FOCUSABLE)].find(visibleEl) ?? null;
}
/** Move focus one Tab stop on from `from`, as the Tab that closed a menu would have. */
function stepTab(from: HTMLElement, dir: 1 | -1) {
  const stops = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (n) => n.tabIndex >= 0 && visibleEl(n) && !n.closest('[inert]')
  );
  const i = stops.indexOf(from);
  const next = i < 0 ? null : stops[i + dir];
  next?.focus();
}

/** Where focus goes when a menu closes: an element, or a function asked then (its trigger may have left the page by now). */
export type MenuReturn = HTMLElement | null | (() => HTMLElement | null);

let menuKey = 0;

const onWindowResize = (fn: () => void) => {
  window.addEventListener('resize', fn);
  return () => window.removeEventListener('resize', fn);
};
/** The window's width in CSS pixels (the editor fills the window), kept current as it is resized. */
/** Sent on the window when the toolbar's bottom edge moves (its rows wrap), so what sits below it can measure again. */
export const TOOLBAR_MOVED = 'builder:toolbar-moved';

export const useWindowWidth = () => useSyncExternalStore(onWindowResize, () => window.innerWidth);

/** A menu's rows, or a function that returns them: a function is read again each time the menu's owner renders, so
 *  a menu showing something that changes while it is open (a roster, a time left) stays true. */
export type MenuItems = MenuItem[] | (() => MenuItem[]);

/** What a menu button spreads: aria-haspopup, and aria-expanded while its own menu is up. */
export type MenuTriggerProps = { 'aria-haspopup': 'menu'; 'aria-expanded': boolean; 'data-menu-trigger': string };
/** A hook's `triggerProps`, handed to triggers rendered further down than the hook's owner (the rows of a tree). */
export const MenuTriggers = createContext<(key?: string) => MenuTriggerProps>((key = 'menu') => ({
  'aria-haspopup': 'menu',
  'aria-expanded': false,
  'data-menu-trigger': key
}));

/**
 * Where a sidebar row's menu opens with useMenu's `open(x, y, …, { beside: true })`: past the sidebar's canvas-side
 * edge, its top level with the row (`row`, the closest match of `el`), so it can use the window's whole height and
 * covers none of the rows it acts on, from the pointer, a right-click or the keyboard alike (Layers, Pages).
 */
export function besideSidebar(el: HTMLElement, row: string): { x: number; y: number } {
  const r = (el.closest<HTMLElement>(row) ?? el).getBoundingClientRect();
  const panel = el.closest('.side-panel')?.getBoundingClientRect() ?? r;
  // The sidebar's canvas-side edge: its left as the editor reads right to left (#4564).
  return el.matches(':dir(rtl)') ? { x: panel.left - 6, y: r.top } : { x: panel.right + 6, y: r.top };
}

/**
 * Hook that shows a menu at a position, or below its trigger. A button that opens it spreads `triggerProps(key)`:
 * aria-haspopup, and aria-expanded rendered from the hook's state, true only on the button whose menu is up (`key`
 * tells apart the buttons that share one hook). primitives.css draws that button pressed in while its menu is up.
 */
export function useMenu() {
  const [menu, setMenu] = useState<{
    key: number;
    x: number;
    y: number;
    items: MenuItems;
    label?: string;
    trigger?: HTMLElement;
    owner?: string;
    alignEnd?: boolean;
    returnTo?: MenuReturn;
    focusLast?: boolean;
    above?: boolean;
    beside?: boolean;
    portalOwner?: string;
  } | null>(null);
  const close = useCallback(() => setMenu(null), []);
  // The same function until another trigger's menu opens or it closes, so what is handed it (MenuTriggers, which every
  // Layers row reads) changes only then, and a row a selection change leaves alone stays so.
  const owner = menu?.owner;
  const triggerProps = useCallback(
    (key = 'menu'): MenuTriggerProps => ({ 'aria-haspopup': 'menu', 'aria-expanded': owner === key, 'data-menu-trigger': key }),
    [owner]
  );
  /** Close the menu if its trigger has left the page (a toolbar control that moved into another menu). */
  const closeIfTriggerGone = useCallback(() => setMenu((m) => (m?.trigger && !m.trigger.isConnected ? null : m)), []);
  const node = menu
    ? (() => {
        const { key, owner: _owner, ...props } = menu;
        return <Menu key={key} {...props} returnTo={menu.returnTo ?? menu.trigger} onClose={close} />;
      })()
    : null;
  return {
    node,
    isOpen: !!menu,
    close,
    /** The props for a button that opens this menu with `openAt`. */
    triggerProps,
    closeIfTriggerGone,
    /** Open at a point (right-click); focus returns to `returnTo` (the row) on close. With `beside`, the point is the
     *  menu's top left and it shifts up to fit rather than flipping. */
    open: (x: number, y: number, items: MenuItems, label?: string, returnTo?: MenuReturn, opts?: { beside?: boolean }) =>
      setMenu({ key: ++menuKey, x, y, items, label, returnTo, beside: opts?.beside }),
    /** Open below a trigger button; small icon triggers align the menu's right edge with theirs. With
     *  `focusLast` (Up arrow on the trigger), a keyboard-opened menu starts on its last item. With `above`, it opens
     *  over the trigger instead (a control at the foot of a panel, so the menu does not cover what sits under it). With
     *  `beside`, it opens past the sidebar's edge, level with the trigger (a sidebar row's menu, which can then use the
     *  window's whole height and covers none of the rows it acts on). `returnTo` takes focus back instead of the
     *  trigger (a button that hides once its menu closes; as a function, asked when it does, for a trigger that may be gone). */
    openAt: (
      el: HTMLElement,
      items: MenuItems,
      label?: string,
      opts?: { focusLast?: boolean; above?: boolean; beside?: boolean; end?: boolean; portalOwner?: string; returnTo?: MenuReturn }
    ) => {
      if (menu?.trigger === el) return setMenu(null);
      const r = el.getBoundingClientRect();
      // `end` aligns the menu's right edge with any trigger's, as a small one's always is: for a trigger at a panel's
      // right edge, so the menu opens over the panel rather than over the rail beside it.
      const narrow = r.width < 48 || !!opts?.end;
      setMenu({
        key: ++menuKey,
        x: narrow ? r.right : r.left,
        y: r.bottom + 4,
        items,
        label,
        trigger: el,
        owner: el.dataset.menuTrigger,
        alignEnd: narrow,
        focusLast: opts?.focusLast,
        above: opts?.above,
        beside: opts?.beside,
        portalOwner: opts?.portalOwner,
        returnTo: opts?.returnTo
      });
    }
  };
}

/**
 * Tabs (WAI-ARIA APG tabs pattern): one tab stop, Left/Right/Home/End move and activate. Tabs renders the
 * panels as well as the tabs, every one of them, so each tab's aria-controls always names an element on the
 * page. A panel's content is rendered only while it is shown, unless `keepMounted` keeps it (and its state)
 * while hidden. `bar` sets the tabs in a band of their own (the band carries the divider and the inset, the tabs share
 * the space inside it), as Site styles' strip is. `orientation="vertical"` stacks them as a list of sections beside the
 * panels (App settings' sidebar): Up and Down move then, as the list is drawn, and the list says so to assistive technology.
 */
export function Tabs<T extends string>({
  value,
  options,
  onChange,
  label,
  idBase,
  className = 'tabs',
  bar,
  focusablePanels = false,
  keepMounted = false,
  panelClassName,
  panelStyle,
  panelsStyle,
  disabled = false,
  orientation = 'horizontal',
  tabClassName
}: {
  value: T;
  /** `hint`: a short state worth saying about a tab (files missing), its tooltip and description; the name stays the label. */
  /** `style`: the tab's own, for a tab sized by what it shows (a picture's width). */
  options: Array<{
    value: T;
    label: ReactNode;
    icon?: ReactNode;
    extra?: ReactNode;
    hint?: string;
    style?: React.CSSProperties;
    panel: () => ReactNode;
  }>;
  onChange: (v: T) => void;
  label: string;
  idBase: string;
  className?: string;
  /** When set, the tablist sits in an element with this class. */
  bar?: string;
  /**
   * Each panel is a Tab stop of its own, between the tabs and the panel's first control (WAI-ARIA APG), for panels whose
   * opening words matter: Tab from the tabs reaches them, and a long panel can be scrolled from the keyboard.
   */
  focusablePanels?: boolean;
  keepMounted?: boolean;
  panelClassName?: string;
  panelStyle?: React.CSSProperties;
  /** When set, the panels are wrapped in one element with this style. */
  panelsStyle?: React.CSSProperties;
  /** No other tab can be chosen, by pointer or key, while the shown one is busy: its tab keeps its place in the tab order. */
  disabled?: boolean;
  orientation?: 'horizontal' | 'vertical';
  /** Each tab's class, for a list styled as something other than the dialog tab strip or a dock. */
  tabClassName?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: React.KeyboardEvent) => {
    if (disabled) return;
    const i = options.findIndex((o) => o.value === value);
    const step = orientation === 'vertical' ? (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0) : rowStep(e.key, e.currentTarget);
    const n = step ? i + step : e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : null;
    if (n === null) return;
    e.preventDefault();
    const next = options[(n + options.length) % options.length];
    onChange(next.value);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(`#${CSS.escape(`${idBase}-tab-${next.value}`)}`)?.focus());
  };
  const panels = options.map((o) => (
    <div
      key={o.value}
      role="tabpanel"
      id={`${idBase}-panel-${o.value}`}
      aria-labelledby={`${idBase}-tab-${o.value}`}
      className={panelClassName}
      style={panelStyle}
      tabIndex={focusablePanels ? 0 : undefined}
      hidden={o.value !== value}
    >
      {keepMounted || o.value === value ? o.panel() : null}
    </div>
  ));
  const list = (
    <div
      ref={ref}
      className={className}
      role="tablist"
      aria-label={label}
      aria-orientation={orientation === 'vertical' ? 'vertical' : undefined}
      onKeyDown={move}
    >
      {options.map((o) => {
        const tab = (
          <button
            key={o.value}
            id={`${idBase}-tab-${o.value}`}
            role="tab"
            className={tabClassName ?? (className === 'tabs' ? 'tab' : 'dock-tab')}
            aria-selected={value === o.value}
            aria-controls={`${idBase}-panel-${o.value}`}
            aria-disabled={(disabled && value !== o.value) || undefined}
            tabIndex={value === o.value ? 0 : -1}
            style={o.style}
            onClick={() => !disabled && onChange(o.value)}
          >
            {o.icon}
            {o.label}
            {o.extra}
          </button>
        );
        return o.hint ? (
          <Tooltip key={o.value} state={o.hint}>
            {tab}
          </Tooltip>
        ) : (
          tab
        );
      })}
    </div>
  );
  return (
    <>
      {bar ? <div className={bar}>{list}</div> : list}
      {panelsStyle ? <div style={panelsStyle}>{panels}</div> : panels}
    </>
  );
}

/**
 * A collapsible section (WAI-ARIA APG accordion/disclosure). `level` makes its header row a heading at that
 * level, so assistive technology can move between sections by heading. The controlled region always exists
 * (hidden while closed) so aria-controls resolves; its children mount only while open.
 */
export function Section({
  title,
  children,
  defaultOpen = true,
  actions,
  id,
  scope,
  level,
  remember = true,
  keepMounted,
  headId,
  closedScope
}: {
  title: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  actions?: ReactNode;
  id?: string;
  /** An id for the head's button, for a link that lands on the section by it. */ headId?: string;
  scope?: ReactNode;
  /** What the section's head says while it is closed (in place of `scope`): the one fact its body would show. */
  closedScope?: ReactNode;
  level?: number;
  remember?: boolean;
  /** Keep the fields inside while closed, so text kept in one (refused, unsaved) is still there when it opens. */ keepMounted?: boolean;
}) {
  // `remember: false` for a section with nothing in it: closing it says nothing about the others that share its ID.
  const key = id && remember ? `section:${id}` : null;
  const bodyId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(() => (key && localStorage.getItem(key) !== null ? localStorage.getItem(key) === '1' : defaultOpen));
  const [landing, setLanding] = useState<{ focus?: string } | null>(null);
  // A section that starts being remembered (it gained something to show) takes the saved choice.
  useEffect(() => {
    const saved = key ? localStorage.getItem(key) : null;
    if (saved !== null) setOpen(saved === '1');
  }, [key]);
  useEffect(() => {
    if (!id) return;
    const onOpen = (e: Event) => {
      // The section's ID alone (as older callers send it) opens and scrolls to it.
      const detail = (e as CustomEvent<string | { id: string; scroll?: boolean; focus?: string }>).detail;
      const { id: target, scroll = true, focus } = typeof detail === 'string' ? { id: detail } : (detail ?? { id: '' });
      if (target !== id) return;
      setOpen(true);
      if (key) localStorage.setItem(key, '1');
      // Opened on the way to something inside it, which then takes the scroll and the focus itself.
      if (scroll) setLanding({ focus });
    };
    window.addEventListener('inspector-open-section', onOpen);
    return () => window.removeEventListener('inspector-open-section', onOpen);
  }, [id, key]);
  // A kept-mounted field exists while hidden. Start scrolling only after React has opened the section.
  useLayoutEffect(() => {
    if (!landing) return;
    const frame = requestAnimationFrame(() => {
      const el = rootRef.current;
      const scroller = el?.closest<HTMLElement>('.panel-body');
      if (!el || !scroller) return;
      const control = (landing.focus && el.querySelector<HTMLElement>(landing.focus)) || null;
      const head = scroller.querySelector<HTMLElement>('.insp-head')?.offsetHeight ?? 0;
      // A Style section's sizes and states band sticks under the header too: a row after it lands below both.
      const band = control ? el.querySelector<HTMLElement>('.style-scope') : null;
      const under = band && band.compareDocumentPosition(control!) & Node.DOCUMENT_POSITION_FOLLOWING ? band.offsetHeight : 0;
      const at = (node: HTMLElement) => node.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      // The section's heading and what it says stay in view above the control when both fit, so a control reached from
      // elsewhere arrives with what it is about (#5927); a control further down lands just under the header instead.
      const fits =
        !!control && !under && control.getBoundingClientRect().bottom - el.getBoundingClientRect().top <= scroller.clientHeight - head;
      const top = (fits ? at(el) : at(control ?? el)) - head - under;
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      scroller.scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' });
      (control ?? el.querySelector<HTMLElement>('.section-head'))?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [landing]);
  return (
    <div className="section" ref={rootRef} data-section={id}>
      <div className="row" role={level ? 'heading' : undefined} aria-level={level}>
        <button
          id={headId}
          className="section-head grow"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => {
            setOpen(!open);
            if (key) localStorage.setItem(key, open ? '0' : '1');
          }}
        >
          <ChevronDown className="chev" />
          {title}
          {!open && closedScope ? <span className="scope">{closedScope}</span> : scope && <span className="scope">{scope}</span>}
        </button>
        {actions}
      </div>
      {open || keepMounted ? (
        <div className="section-body" id={bodyId} hidden={!open}>
          {children}
        </div>
      ) : (
        <div id={bodyId} hidden />
      )}
    </div>
  );
}

/**
 * A field to return to (Keep editing after leaving a project, the toolbar's Not saved), its panel shown first when it is
 * closed (`reveal`) and the closed Section that keeps it opened. Showing the panel can take the field away (the page it
 * was for is not the one selected now): its text is kept for its place then, which `draftKey` goes on to.
 */
export function revealable(el: HTMLElement, reveal?: (() => void) | null, draftKey?: string): Refocusable {
  const self: Refocusable = {
    draftKey,
    get isConnected() {
      return el.isConnected;
    },
    inside: (root) => root instanceof Node && root.contains(el),
    focus: () => {
      reveal?.();
      // A field on a tab not shown (kept mounted, as Site styles keeps its tabs) is shown by choosing its tab.
      const pane = el.closest<HTMLElement>('[role="tabpanel"][hidden]');
      if (pane?.id) document.querySelector<HTMLButtonElement>(`[role="tab"][aria-controls="${CSS.escape(pane.id)}"]`)?.click();
      const body = el.closest<HTMLElement>('.section-body[hidden]');
      if (body?.id) document.querySelector<HTMLButtonElement>(`.section-head[aria-controls="${CSS.escape(body.id)}"]`)?.click();
      // What shows it renders over the next frames: keep trying until the field can take focus.
      const tryFocus = (frames: number) => {
        if (!el.isConnected) {
          const place = draftKey ? retainedField(draftKey) : null;
          if (place && place !== self) place.focus();
          return;
        }
        el.focus();
        if (document.activeElement !== el && frames > 0) requestAnimationFrame(() => tryFocus(frames - 1));
      };
      tryFocus(10);
    }
  };
  return self;
}

/** A field's place to return to once its control has gone (another page is selected): `reopen` shows it again, a new
 *  control there taking up the text, while `alive` says it is still in the project. */
function reopenable(draftKey: string, reopen: () => void, alive?: () => boolean): Refocusable {
  return {
    draftKey,
    get isConnected() {
      return alive?.() ?? true;
    },
    focus: reopen
  };
}

export { openSection } from '../lib/open-section';

/** What an info button is named after: its field's label when that is text, else a plain fallback. */
const infoName = (label: ReactNode) => (typeof label === 'string' ? label : 'this setting');

/** Closes the info bubble that is open, so opening another never leaves two on screen; and whether it was pinned. */
let closeOpenTip: (() => void) | null = null;
let openTipPinned = false;

/**
 * A field's optional explanation behind a small info button beside its label (a toggletip, as Carbon's Toggletip and
 * Spectrum's ContextualHelp have it). A field's own hint is one visible line for what it is doing now (a meter, what
 * an empty value uses, a consequence of its current state); what it is for, and advice about it, goes here.
 *
 * Click, Enter or Space opens it and keeps it open (announced once); resting the pointer on the button previews it,
 * and it stays while the pointer is on the button, the bubble or the gap between them (WCAG 1.4.13). Escape, a click
 * elsewhere or moving focus on closes it, and Escape returns focus to the button when it was there; scrolling moves it
 * with its button. Only one is open at a time, and a pinned one is never replaced by a passing hover. The button sits
 * beside the label, never inside it, so opening it never focuses or toggles the field. Field, ChoiceField, SwitchRow
 * and ImageEditor also describe their control by the same text (a hidden copy), so a screen reader hears it with the
 * field without opening anything.
 */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<null | 'hover' | 'pinned'>(null);
  const timer = useRef<number | undefined>(undefined);
  const later = (fn: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(fn, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    const el = bubble.current;
    const b = button.current;
    if (!open || !el || !b) return;
    const close = () => setOpen(null);
    if (closeOpenTip && closeOpenTip !== close) closeOpenTip();
    closeOpenTip = close;
    openTipPinned = open === 'pinned';
    const panel = b.closest<HTMLElement>('.panel-body');
    const place = () => {
      const r = b.getBoundingClientRect();
      // Scrolled out of sight (under the panel's sticky header counts), it closes; otherwise it follows its button.
      const view = panel?.getBoundingClientRect();
      const head = panel?.querySelector<HTMLElement>('.insp-head')?.getBoundingClientRect();
      // An open list row's head held under it covers the row's own settings as well (#5851).
      const heldHead = b.closest('.list-editor-item[data-open]')?.querySelector(':scope > .list-editor-head');
      const held = heldHead && !heldHead.contains(b) ? heldHead.getBoundingClientRect() : undefined;
      const covered = Math.max(head && view && head.bottom > view.top ? head.bottom : -Infinity, held ? held.bottom : -Infinity);
      const ceiling = Math.max(8, Number.isFinite(covered) ? covered + 4 : (view?.top ?? 0) + 4);
      const floor = Math.min(window.innerHeight - 8, (view?.bottom ?? window.innerHeight) - 4);
      if (view && (r.bottom < ceiling || r.top > view.bottom)) return close();
      // Above the label, so the field it explains stays in view; below it when there is no room above. Kept within
      // the panel's fields, which sit 14px in from its content edges, and within the window otherwise.
      const [min, max] = view && panel ? [view.left + 14, view.left + panel.clientWidth - 14] : [8, window.innerWidth - 8];
      const left = Math.max(min, Math.min(r.left - 8, max - el.offsetWidth));
      // Above, unless that would cover the panel's header or the dock's tabs.
      const above = r.top - 6 - el.offsetHeight;
      const fits = above >= ceiling;
      const top = fits ? above : Math.min(r.bottom + 6, floor - el.offsetHeight);
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      // Which side the button is on, for the strip that keeps the pointer's path to the bubble unbroken.
      el.dataset.side = fits ? 'above' : 'below';
    };
    place();
    const inside = (t: EventTarget | null) => t instanceof Node && (el.contains(t) || b.contains(t));
    const away = (e: Event) => {
      if (!inside(e.target)) setOpen(null);
    };
    // Scrolling moves it with its button rather than taking it away while it is being read.
    const scrolled = (e: Event) => {
      if (!(e.target instanceof Node && el.contains(e.target))) place();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Closing the bubble is all this Escape does: the selection, a dialog or a menu behind it stays.
      e.preventDefault();
      e.stopPropagation();
      // Focus comes back to the button only from the button or the bubble: a preview shown while typing elsewhere
      // closes and leaves the caret where it was.
      const from = document.activeElement;
      setOpen(null);
      if (inside(from)) b.focus();
    };
    document.addEventListener('pointerdown', away, true);
    // Tabbing on to the next field closes it, so it never sits over what is being typed.
    document.addEventListener('focusin', away, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', away);
    return () => {
      if (closeOpenTip === close) {
        closeOpenTip = null;
        openTipPinned = false;
      }
      document.removeEventListener('focusin', away, true);
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', away);
    };
  }, [open]);
  const enter = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    if (open) window.clearTimeout(timer.current);
    // A tip someone pinned open stays: passing over another button doesn't replace it.
    else if (!openTipPinned) later(() => setOpen((o) => o ?? 'hover'), 350);
  };
  const leave = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    if (open === 'pinned') return;
    later(() => setOpen((o) => (o === 'hover' ? null : o)), 200);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="info-tip"
        aria-label={`About ${label}`}
        aria-expanded={!!open}
        aria-controls={open ? id : undefined}
        // Previewed, the button is described by what it shows; pressed open, the status below says it (once).
        aria-describedby={open === 'hover' ? id : undefined}
        onClick={() => {
          window.clearTimeout(timer.current);
          setOpen((o) => (o === 'pinned' ? null : 'pinned'));
        }}
        onPointerEnter={enter}
        onPointerLeave={leave}
      >
        <Info aria-hidden="true" />
      </button>
      {/* Opened by a press, it is said at once, as a toggletip is: a screen reader hears it without moving. */}
      <span className="sr-only" role="status">
        {open === 'pinned' ? children : null}
      </span>
      {open &&
        createPortal(
          <div ref={bubble} id={id} role="tooltip" className="info-bubble" onPointerEnter={enter} onPointerLeave={leave}>
            {children}
          </div>,
          document.body
        )}
    </>
  );
}

/** The hidden copy of a field's explanation its control is described by, so it is heard without opening the button. */
const InfoText = ({ id, children }: { id: string; children: ReactNode }) => (
  <span id={id} hidden>
    {children}
  </span>
);

/**
 * A labelled field. The label, hint and error are wired to the single control child (id, aria-describedby). `hint` is
 * at most one visible line under the control, for what the field is doing now; `info` is its optional explanation,
 * behind an info button beside the label (see InfoTip).
 */
export function Field({
  label,
  children,
  hint,
  info,
  infoLabel,
  error,
  footnote,
  extra,
  action,
  controlId: explicitId
}: {
  label?: ReactNode;
  children: ReactNode;
  hint?: ReactNode;
  info?: ReactNode;
  /** The info button's name, when the label is not plain text. */ infoLabel?: string;
  error?: ReactNode;
  /** What stays true under the control whatever it holds: shown after the hint, and beside an error too. */ footnote?: ReactNode;
  extra?: ReactNode;
  /** A control at the end of the label's row, beside the label and never inside it (a field's own AI action). */ action?: ReactNode;
  controlId?: string;
}) {
  const generated = useId();
  const id = explicitId ?? generated;
  const noteId = `${id}-note`;
  const infoId = `${id}-info`;
  const footId = `${id}-foot`;
  const labelable = (t: unknown) => t === 'input' || t === 'select' || t === 'textarea' || t === DraftInput || t === CodeArea;
  const only =
    Children.count(children) === 1 && isValidElement(children) && labelable(children.type)
      ? (children as ReactElement<Record<string, unknown>>)
      : null;
  // A composite child (a field plus its buttons) passes controlId and wires `${controlId}-note` itself. A single control
  // keeps an ID of its own, and the label names that one.
  const controlId = (only?.props.id as string | undefined) ?? explicitId ?? (only ? id : undefined);
  const note = error || hint;
  // A single control is described by the note (beside any description of its own, in the order it gives when it
  // wires the note itself), then by its explanation, and marked by the error, whether its ID was given or generated.
  const own = ((only?.props['aria-describedby'] as string | undefined) ?? '').split(/\s+/).filter(Boolean);
  const noted = note && !own.includes(noteId) ? [noteId, ...own] : own;
  const described = footnote ? [...noted, footId] : noted;
  const describedBy = (info && !described.includes(infoId) ? [...described, infoId] : described).join(' ') || undefined;
  const control = only
    ? cloneElement(only, { id: controlId, 'aria-describedby': describedBy, 'aria-invalid': error ? true : only.props['aria-invalid'] })
    : children;
  // A composite child (a segmented control, a row of fields) is named as a group by the label instead.
  const grouped = !controlId && !!label && Children.toArray(children).length > 0;
  const groupDescribedBy = [note ? noteId : '', footnote ? footId : '', info ? infoId : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      {label &&
        (info || action ? (
          // The info button and an action are the label's neighbours, never inside it: inside, they would be part of the
          // field's name, and a click on the action would also reach the field.
          <div className="field-head">
            {controlId ? (
              <label htmlFor={controlId} id={`${controlId}-label`}>
                {label}
              </label>
            ) : (
              // Grouped, it names the group; with no control at all (a note in its place), it is a heading only.
              <div className="field-label" id={grouped ? `${id}-label` : undefined}>
                {label}
              </div>
            )}
            {info && <InfoTip label={infoLabel ?? infoName(label)}>{info}</InfoTip>}
            {(extra || action) && (
              <span className="field-extra">
                {extra}
                {action}
              </span>
            )}
          </div>
        ) : !controlId ? (
          <div className="field-label" id={grouped ? `${id}-label` : undefined}>
            <span className="grow">{label}</span>
            {extra}
          </div>
        ) : (
          <label htmlFor={controlId} id={`${controlId}-label`}>
            <span className="grow">{label}</span>
            {extra}
          </label>
        ))}
      {grouped ? (
        <div role="group" aria-labelledby={`${id}-label`} aria-describedby={groupDescribedBy}>
          {control}
        </div>
      ) : (
        control
      )}
      {error ? (
        <div className="field-error" id={noteId}>
          {error}
        </div>
      ) : hint ? (
        <div className="field-hint" id={noteId}>
          {hint}
        </div>
      ) : null}
      {footnote && (
        <div className="field-hint" id={footId}>
          {footnote}
        </div>
      )}
      {info && <InfoText id={infoId}>{info}</InfoText>}
    </div>
  );
}

/**
 * What the tooltip of an option with only a `title` says: an icon-only option is named by it, with whatever its `title`
 * adds after the name (a size, a hint) on the state line; an option with a visible label is not named again, so its
 * `title` (what it does, or why it is unavailable), past that label, is the state line alone.
 */
function optionTip<T extends string>(o: SegmentedOption<T>): { label?: string; state?: string } {
  const past = (title: string, name: string) => (title.startsWith(name) ? title.slice(name.length).replace(/^\s*[,:·]\s*/, '') : title);
  if (o.label !== undefined && o.label !== null && o.label !== false && o.label !== '') {
    const visible = o.name ?? (typeof o.label === 'string' ? o.label : undefined);
    return { state: o.title && visible ? past(o.title, visible) || undefined : o.title };
  }
  const label = o.name ?? o.title;
  if (!o.name || !o.title || o.title === o.name) return { label };
  return { label, state: past(o.title, o.name) || undefined };
}

/** One option of a Segmented control. */
export interface SegmentedOption<T extends string> {
  value: T;
  label?: ReactNode;
  icon?: ReactNode;
  /** The tooltip: what the option does, or why it is unavailable. */
  title?: string;
  /**
   * The app's tooltip (#2961) in place of the native `title`: its second line, what the option does or why it is
   * unavailable. Its first line is the option's `name` when the label is not shown, and `shortcut`'s keycaps follow.
   * Not for `cards`, which describe themselves.
   */
  tip?: string;
  /** The row of Settings' keyboard shortcuts that does what the option does. */
  shortcut?: ShortcutId;
  /** The accessible name when the label is not shown (icon-only); defaults to the title. */
  name?: string;
  /** Unavailable: shown, skipped by the arrow keys. */
  disabled?: boolean;
  /** As tabs: the ID of the element the option shows. */
  controls?: string;
  /** With `cards`: a line under the label saying what the option is, which describes it without being its name. */
  detail?: ReactNode;
}

/**
 * A row of mutually exclusive options in one tray. It is a radio group (WAI-ARIA APG): one tab stop, and the arrow
 * keys (and Home and End) move and choose. With `tabs` it switches the view below it and is a tab list instead (APG
 * Tabs): Left, Right, Home and End, `aria-selected`, and each option names the panel it shows (`controls`, which also
 * gives the tab the ID `{controls}-tab` for that panel's label). `labelledBy` and `describedBy` name it from visible
 * text; `label` names it otherwise. An unavailable option with a title (its reason) stays focusable, marked
 * aria-disabled, so the reason can be read from the keyboard; it is skipped by the arrow keys either way.
 * With `cards` the options are radio cards in a grid instead of one tray, each with its icon, its label and a `detail`
 * line under it: for a choice whose options need a word of explanation (where a website publishes, which kind of site
 * it is). The label alone names each option; its detail describes it.
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  full,
  label,
  tabs,
  cards,
  labelledBy,
  describedBy,
  onMouseDown,
  onRefused,
  reselect,
  sizes,
  narrowed,
  locked
}: {
  value: T | null;
  options: Array<SegmentedOption<T>>;
  onChange: (v: T) => void;
  full?: boolean;
  /** Read, never changed (inside LockedFields, through ChoiceField): every option is held but stays focusable, the
   *  chosen one the tab stop, so the choice can still be reached and read from the keyboard. */
  locked?: boolean;
  /** A click on the chosen option chooses it again: for a choice that does more than show it (a preview size that
   *  also says which size is styled). */
  reselect?: boolean;
  /** A tray of screen sizes, the toolbar's or the Style area's: a lighter edge, and a heavier line on the chosen glyph. */
  sizes?: boolean;
  /** The chosen option is a narrowed choice, one size styled alone. It looks as any chosen option does; the class marks
   *  the state, which the caller shows (the toolbar's pencil, the line under the Style area's tray). */
  narrowed?: boolean;
  label?: string;
  /** A radio group: the default, said for readers of the call. */ radio?: boolean;
  tabs?: boolean;
  /** Radio cards, each with a detail line. */ cards?: boolean;
  labelledBy?: string;
  describedBy?: string;
  onMouseDown?: (e: React.MouseEvent<HTMLDivElement>) => void;
  /** An unavailable option was pressed: the moment to say why. */ onRefused?: (v: T) => void;
}) {
  const cardId = useId();
  const chosen = options.findIndex((o) => o.value === value);
  const firstOn = options.findIndex((o) => !o.disabled);
  // The tab stop: the chosen option, or the first available one when the chosen one is unavailable (or none is chosen).
  // With none available, the chosen one (its reason is in its title), or the first.
  const current = chosen >= 0 && !options[chosen].disabled ? chosen : firstOn >= 0 ? firstOn : Math.max(0, chosen);
  const move = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (locked) return;
    const buttons = [...e.currentTarget.querySelectorAll('button')];
    // From the focused option, since a saved value can lag behind quick presses.
    const from = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const start = from < 0 ? current : from;
    let next: number;
    if (e.key === 'Home' || e.key === 'End') {
      const order = options.map((_, i) => i);
      next = (e.key === 'Home' ? order : order.reverse()).find((i) => !options[i].disabled) ?? -1;
    } else {
      // A horizontal tab list leaves Up and Down to the page.
      const step = rowStep(e.key, e.currentTarget) || (tabs ? 0 : e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0);
      if (!step || !options.length) return;
      next = start;
      for (let n = 0; n < options.length; n++) {
        next = (next + step + options.length) % options.length;
        if (!options[next].disabled) break;
      }
    }
    e.preventDefault();
    if (next < 0 || options[next].disabled) return;
    onChange(options[next].value);
    buttons[next]?.focus();
  };
  return (
    <div
      className={`segmented${full ? ' full' : ''}${cards ? ' cards' : ''}${sizes ? ' sizes' : ''}${narrowed ? ' narrowed' : ''}`}
      role={tabs ? 'tablist' : 'radiogroup'}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      onKeyDown={move}
      onMouseDown={onMouseDown}
    >
      {options.map((o, i) => {
        const on = value === o.value;
        const state = tabs
          ? { role: 'tab', id: o.controls && `${o.controls}-tab`, 'aria-selected': on, 'aria-controls': o.controls }
          : { role: 'radio', 'aria-checked': on };
        const off = locked ? { 'aria-disabled': true } : o.disabled ? (o.title ? { 'aria-disabled': true } : { disabled: true }) : {};
        // The option's own words (`tip`) when it has them, else its `title` split into a name and what follows it.
        const tip = o.tip ? { label: o.label ? undefined : o.name, shortcut: o.shortcut, state: o.tip } : optionTip(o);
        if (cards)
          return (
            <Tooltip key={o.value} {...tip}>
              <button
                type="button"
                {...state}
                {...off}
                tabIndex={i === current ? 0 : -1}
                onClick={() => !on && !o.disabled && !locked && onChange(o.value)}
                aria-labelledby={`${cardId}-${i}`}
                aria-describedby={o.detail ? `${cardId}-${i}-detail` : undefined}
              >
                <span className="seg-card-head">
                  {/* A radio card's own mark, as the New project starters have: the choice never rests on its ring alone. */}
                  {!tabs && (
                    <span className="seg-card-mark" aria-hidden="true">
                      {on && <Check />}
                    </span>
                  )}
                  {o.icon}
                  <span className="seg-card-label" id={`${cardId}-${i}`}>
                    {o.name ?? o.label}
                  </span>
                </span>
                {o.detail && (
                  <span className="seg-card-detail" id={`${cardId}-${i}-detail`}>
                    {o.detail}
                  </span>
                )}
              </button>
            </Tooltip>
          );
        return (
          <Tooltip key={o.value} {...tip}>
            <button
              type="button"
              {...state}
              {...off}
              tabIndex={i === current ? 0 : -1}
              onClick={() => (locked ? undefined : o.disabled ? onRefused?.(o.value) : (!on || reselect) && onChange(o.value))}
              aria-label={o.name ?? (o.label ? undefined : o.title)}
            >
              {o.icon}
              {/* A text label reserves its chosen (bold) width, so choosing an option never moves its neighbours. */}
              {typeof o.label === 'string' ? (
                <span className="seg-label" data-label={o.label}>
                  {o.label}
                </span>
              ) : (
                o.label
              )}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}

/**
 * A segmented choice with a visible label above it and, optionally, a hint under it: the label names the group (a
 * radio group, so one tab stop and the arrow keys) and the hint describes it. Use it wherever a Segmented answers a
 * question the surrounding form does not already ask.
 */
export function ChoiceField<T extends string>({
  label,
  hint,
  info,
  error,
  value,
  options,
  onChange,
  full
}: {
  label: ReactNode;
  hint?: ReactNode;
  info?: ReactNode;
  /** Why the saved value cannot be used, said in the hint's place; with none chosen, `value` is null. */ error?: ReactNode;
  value: T | null;
  options: Array<SegmentedOption<T>>;
  onChange: (v: T) => void;
  full?: boolean;
}) {
  const id = useId();
  // Inside LockedFields (a project open read-only) the choice is read, never changed, as a field's text is.
  const locked = useContext(LockedFieldsContext);
  const describedBy = [error ? `${id}-error` : hint ? `${id}-hint` : '', info ? `${id}-info` : ''].filter(Boolean).join(' ') || undefined;
  const name = (
    <div className="field-label" id={`${id}-label`}>
      {label}
    </div>
  );
  return (
    <div className="field">
      {info ? (
        <div className="field-head">
          {name}
          <InfoTip label={infoName(label)}>{info}</InfoTip>
        </div>
      ) : (
        name
      )}
      <Segmented
        radio
        full={full}
        labelledBy={`${id}-label`}
        describedBy={describedBy}
        value={value}
        options={options}
        onChange={onChange}
        locked={locked}
      />
      {error ? (
        <div className="field-error" id={`${id}-error`}>
          {error}
        </div>
      ) : (
        hint && (
          <div className="field-hint" id={`${id}-hint`}>
            {hint}
          </div>
        )
      )}
      {info && <InfoText id={`${id}-info`}>{info}</InfoText>}
    </div>
  );
}

/**
 * A line of short facts about one thing ("1024 × 1280", "185 KB", "WebP"), told apart by spacing rather than a
 * character between them (docs/ui-copy.md). A screen reader hears a comma between each, and empty facts are left out.
 */
export function Facts({ children, className, id }: { children: ReactNode; className?: string; id?: string }) {
  const facts = Children.toArray(children).filter((c) => c !== '');
  return (
    <span id={id} className={className ? `facts ${className}` : 'facts'}>
      {facts.map((f, i) => (
        <span key={i} className="fact">
          {f}
          {i < facts.length - 1 && <span className="sr-only">, </span>}
        </span>
      ))}
    </span>
  );
}

/** Said after a field's name when its component requires a value there: in its label, so its accessible name says so too. */
export function RequiredMark() {
  return (
    <span className="field-required">
      <span className="sr-only">, </span>required
    </span>
  );
}

/** What a field a component requires says while its value is empty: its own, or the default it shows. */
export const missingNote = (schema: PropSchema, value: unknown): string | undefined =>
  schema.required && isEmptyPropValue(schema, value) ? `Required, but empty: ${requiredHint(schema)}.` : undefined;

export function Switch({
  checked,
  onChange,
  label,
  id,
  labelledBy,
  describedBy,
  invalid,
  disabled: own
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
  id?: string;
  labelledBy?: string;
  describedBy?: string;
  /** A change to it was refused: marked, so a writer counting what is not saved counts it. */
  invalid?: boolean;
  disabled?: boolean;
}) {
  const disabled = useContext(LockedFieldsContext) || own;
  return (
    <button
      type="button"
      id={id}
      className="switch"
      role="switch"
      aria-checked={checked}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

/**
 * A switch with its visible title, an optional one-line hint (what it is doing now) and an optional explanation behind
 * an info button (see InfoTip). Title and hint are one label for the switch, so a click anywhere on the words toggles
 * it; the info button sits beside the title, outside that label, so opening it leaves the switch alone. The switch is
 * named by the title alone and described by the hint, then the explanation.
 */
export function SwitchRow({
  checked,
  onChange,
  label,
  hint,
  info,
  infoLabel,
  id: explicitId,
  invalid,
  errorId,
  disabled
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  info?: ReactNode;
  /** The info button's name, when the label is not plain text. */ infoLabel?: string;
  id?: string;
  /** A change to it was refused, said in the element `errorId` names (beside it, with a way to try again). */
  invalid?: boolean;
  errorId?: string;
  disabled?: boolean;
}) {
  const generated = useId();
  // A switch a destination focuses has an ID of its own (see open-destination).
  const id = explicitId ?? generated;
  const describedBy = [hint ? `${id}-h` : '', info ? `${id}-i` : '', errorId ?? ''].filter(Boolean).join(' ') || undefined;
  const hintNode = hint && (
    <span className="field-hint" id={`${id}-h`}>
      {hint}
    </span>
  );
  return (
    <div className="switch-row">
      {info ? (
        <div className="grow switch-row-text">
          <div className="switch-row-head">
            <label className="switch-row-title" id={`${id}-l`} htmlFor={id}>
              {label}
            </label>
            {/* A word joiner: the button never starts a line of its own after a title that fills one. */}
            {'\u2060'}
            <InfoTip label={infoLabel ?? infoName(label)}>{info}</InfoTip>
          </div>
          {hintNode && <label htmlFor={id}>{hintNode}</label>}
          <InfoText id={`${id}-i`}>{info}</InfoText>
        </div>
      ) : (
        <label className="grow" htmlFor={id}>
          <span className="switch-row-title" id={`${id}-l`}>
            {label}
          </span>
          {hintNode}
        </label>
      )}
      <Switch
        id={id}
        checked={checked}
        onChange={onChange}
        labelledBy={`${id}-l`}
        describedBy={describedBy}
        invalid={invalid}
        disabled={disabled}
      />
    </div>
  );
}

/** Why text typed in a checked field can't be saved, and a correction to offer ("Add https://"). */
export interface DraftProblem {
  message: string;
  /** The text most likely meant, for a button beside the field to save instead. */
  suggestion?: string;
  /** That button's label. */
  fix?: string;
}

/** What a control beside a field built on DraftInput can do with it beyond typing. */
export interface DraftHandle {
  /**
   * Put this text in the field and save it, as typing it and leaving the field would (a checked field's fix). In place,
   * a field that has focus keeps it and saves only this text, never what was typed before it (an arrow key's step).
   */
  commit: (text: string, opts?: { inPlace?: boolean; always?: boolean }) => void;
  /** Commit `text` now as its own undo step (a formatting command's result), checked as typing is when the AI ran. */
  commitNow: (text: string) => unknown;
  /** Put the saved value back over what was typed and kept, as Escape does: nothing is sent, and the draft is settled. */
  discard: () => void;
}

/** Where the fields inside belong in the project, joined to the place around them: a `root` (a node) starts a
 *  place, a `part` (one of its properties, a list row) narrows one and means nothing outside one. A field that
 *  keeps text too long to save finds it again by this place when it comes back (see lib/kept-drafts). */
interface Home {
  key: string;
  /** Whether the place is still in the project; a part narrows its root's. */
  alive?: () => boolean;
}
const FieldHomeContext = createContext<Home | null>(null);

/**
 * Fields that can be read but not changed (a project open read-only, a synced post): inside it every DraftInput is
 * read-only, so its text can still be focused, selected and copied, and every Switch is disabled. Other controls (an
 * image picker, a select) are disabled by their place, as a fieldset does.
 */
const LockedFieldsContext = createContext(false);
export const LockedFields = LockedFieldsContext.Provider;
/**
 * Fields whose typing is never kept outside them for a crash (lib/draft-copies.ts): the post writer's, which saves as
 * the author pauses on its own, and a credential's. Inside it no DraftInput keeps a copy, whatever its place.
 */
const DraftCopiesContext = createContext(true);
export function NoDraftCopies({ children }: { children: ReactNode }) {
  return <DraftCopiesContext.Provider value={false}>{children}</DraftCopiesContext.Provider>;
}
export const useLockedFields = () => useContext(LockedFieldsContext);
export function FieldHome({ root, part, alive, children }: { root?: string; part?: string; alive?: () => boolean; children: ReactNode }) {
  const outer = useContext(FieldHomeContext);
  const within = outer?.alive;
  const home: Home | null = root
    ? { key: root, alive }
    : outer && part
      ? { key: `${outer.key}|${part}`, alive: alive && within ? () => within() && alive() : (alive ?? within) }
      : null;
  return <FieldHomeContext.Provider value={home}>{children}</FieldHomeContext.Provider>;
}
export const useFieldHome = () => useContext(FieldHomeContext);

/** What a commit returns for text over the field's limit: refused before it is sent, and kept for shortening. */
const TOO_LONG = Symbol('too long');

/** A field's visible name, from its label (or its accessible name), for messages about what was typed in it. */
function fieldName(el: HTMLInputElement | HTMLTextAreaElement, ariaLabel?: string): string {
  const label = el.labels?.[0];
  return (label?.querySelector('.grow')?.textContent ?? label?.textContent ?? ariaLabel ?? '').trim();
}

/**
 * What typed text in `el` was for, as History names an edit to it: a field of the element the Inspector shows ("Edit
 * Heading in Split hero on Home"), else the field on the page shown ("Edit Title on About").
 */
function unsentLabel(el: Element | null, name: string): string {
  const s = useStore.getState();
  const state = s.snapshot?.state;
  const field = name || 'a field';
  if (state && s.selection && el?.closest('#dock-panel-inspect')) return fieldLabel(state, field, s.selection);
  const page = state && s.pageId ? state.pages[s.pageId]?.title : undefined;
  return page ? `Edit ${field} on ${page}` : `Edit ${field}`;
}

/**
 * Fields inside save what is typed as the author pauses, as the post writer's text does, rather than only as they are
 * left: a crash or a quit with the caret still in one loses nothing typed before the pause (#2223). Only a field that
 * asks for it (`autosave`) does: an address that changes a page's route mid-word never does. `saved` hears that a
 * field's text has landed with the caret still in it, so the post's bar can say Saved.
 */
const AutosaveFieldsContext = createContext<{ saved?: () => void } | null>(null);
export const AutosaveFields = AutosaveFieldsContext.Provider;

/** A code field's line height and the space above its first line (.code-field in primitives.css): where line N sits. */
const CODE_LINE = 18;
const CODE_PAD = 8;
/** A code field counts against its limit only from this share of it: a limit as long as code's is otherwise never near. */
const CODE_COUNT_AT = 0.8;

/** How many lines `text` has: an empty field has one. */
function codeLines(text: string): number {
  let n = 1;
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) n++;
  return n;
}

/** Where `line` and `column` (both from 1) fall in `text`, kept inside the line and the text. */
function codeOffset(text: string, line: number, column = 1): number {
  let at = 0;
  for (let l = 1; l < line; l++) {
    const next = text.indexOf('\n', at);
    if (next < 0) return text.length;
    at = next + 1;
  }
  const end = text.indexOf('\n', at);
  return Math.min(at + Math.max(0, column - 1), end < 0 ? text.length : end);
}

let codeRuler: CanvasRenderingContext2D | null | undefined;
/** How wide `text` is in a field's code face, its tabs at the field's tab stops: where a column sits along its line. */
function codeWidth(el: HTMLElement, text: string): number {
  const style = getComputedStyle(el);
  const tab = Number.parseInt(style.tabSize, 10) || 2;
  let shown = '';
  for (const ch of text) shown += ch === '\t' ? ' '.repeat(tab - (shown.length % tab)) : ch;
  codeRuler ??= document.createElement('canvas').getContext('2d');
  if (!codeRuler) return shown.length * 7.2;
  codeRuler.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return codeRuler.measureText(shown).width;
}

/**
 * Puts the caret in a field of code at `line` and `column`, scrolled so the caret is in view both ways: where a check
 * found a problem, however far down or along its line.
 */
export function goToCode(el: HTMLTextAreaElement | null | undefined, line: number, column = 1): void {
  if (!el) return;
  el.focus();
  const at = codeOffset(el.value, line, column);
  el.setSelectionRange(at, at);
  const top = (line - 1) * CODE_LINE;
  if (top < el.scrollTop || top + CODE_LINE + 2 * CODE_PAD > el.scrollTop + el.clientHeight)
    el.scrollTop = Math.max(0, top - el.clientHeight / 3);
  // Along the line, as wide as the text before the caret shows.
  const x = codeWidth(el, el.value.slice(el.value.lastIndexOf('\n', at - 1) + 1, at));
  const room = el.clientWidth - 48;
  if (x < el.scrollLeft || x > el.scrollLeft + room) el.scrollLeft = Math.max(0, x - room / 2);
}

/**
 * The frame every field of code shares (DraftInput's `code`, CodeArea), in the code editor's own look (.code-frame): one
 * bordered surface holding a line-number gutter and the text, whose lines stay as written and run on past the edge as
 * the editor's do, rather than wrap, so each number stays beside its line. Pressing a number puts the caret at the start
 * of its line. A foot shows only when there is something to say: that the code is read-only, or the count once the text
 * nears the limit; pressing there keeps the caret in the text, as pressing anywhere in a field does. `mark`: a line a
 * check found a problem on. Which language the field takes is said beside its label (`.code-lang`), not in the frame.
 */
function CodeFrame({
  input,
  text,
  rows,
  mark,
  status,
  readOnly,
  count,
  paint,
  children
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  text: string;
  rows?: number;
  mark?: number;
  status?: string;
  readOnly?: boolean;
  count?: ReactNode;
  paint?: ReactNode;
  children: ReactNode;
}) {
  const lines = codeLines(text);
  const numbers = useMemo(() => Array.from({ length: lines }, (_, i) => i + 1).join('\n'), [lines]);
  const marked = mark && mark <= lines ? mark : 0;
  const gutter = useRef<HTMLSpanElement>(null);
  const band = useRef<HTMLSpanElement>(null);
  // The gutter and the marked line move with the text.
  const follow = useCallback(() => {
    const el = input.current;
    if (!el) return;
    const shift = `translateY(${-el.scrollTop}px)`;
    if (gutter.current) gutter.current.style.transform = shift;
    if (band.current) band.current.style.transform = shift;
  }, [input]);
  useLayoutEffect(follow, [follow, text, marked]);
  useEffect(() => {
    const el = input.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(follow);
    watch.observe(el);
    return () => watch.disconnect();
  }, [input, follow]);
  const press = (e: React.MouseEvent<HTMLElement>) => {
    const el = input.current;
    if (!el || el.disabled || e.target === el || e.button !== 0) return;
    e.preventDefault();
    const numbered = (e.target as HTMLElement).closest('.code-gutter');
    if (!numbered) return el.focus();
    const line = Math.floor((e.clientY - numbered.getBoundingClientRect().top - CODE_PAD + el.scrollTop) / CODE_LINE) + 1;
    goToCode(el, Math.min(lines, Math.max(1, line)));
  };
  const at = (line: number) => ({ top: CODE_PAD + (line - 1) * CODE_LINE });
  return (
    <span
      className={`code-field${readOnly ? ' readonly' : ''}`}
      style={{ '--code-rows': rows ?? 4, '--code-digits': String(lines).length } as CSSProperties}
      onMouseDown={press}
      onScrollCapture={follow}
    >
      {/* The numbers and the code read left to right whichever way the editor does; the foot is the editor's (#4564). */}
      <span className="code-body" dir="ltr">
        {marked > 0 && <span className="code-band" ref={band} style={at(marked)} aria-hidden="true" />}
        <span className="code-gutter" aria-hidden="true">
          <span className="code-gutter-lines" ref={gutter}>
            {numbers}
            {marked > 0 && (
              <span className="code-gutter-mark" style={at(marked)}>
                {marked}
              </span>
            )}
          </span>
        </span>
        {children}
        {paint}
      </span>
      {(status || count) && (
        <span className="code-foot">
          {status && <span className="badge">{status}</span>}
          {count}
        </span>
      )}
    </span>
  );
}

/**
 * A field of code that is not a DraftInput (a request's headers and body, a pasted key): a textarea in the frame every
 * field of code shares (CodeFrame), kept exactly as typed. A Field labels and describes it as it would a textarea.
 */
export function CodeArea({
  ref,
  value,
  rows,
  className,
  ...rest
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value'> & { ref?: Ref<HTMLTextAreaElement>; value: string }) {
  const input = useRef<HTMLTextAreaElement | null>(null);
  const setInput = useCallback(
    (el: HTMLTextAreaElement | null) => {
      input.current = el;
      if (typeof ref === 'function') ref(el);
      else if (ref) ref.current = el;
    },
    [ref]
  );
  return (
    <CodeFrame input={input} text={value} rows={rows} readOnly={!!rest.readOnly}>
      <textarea
        ref={setInput}
        className={className ? `code-input ${className}` : 'code-input'}
        rows={rows}
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        autoComplete="off"
        value={value}
        {...rest}
      />
    </CodeFrame>
  );
}

/** What a field of code knows of its language (components/CodePaint.tsx): HTML or CSS. */
export interface CodeFieldSupport {
  /** The coloured copy of the text drawn over the textarea, with what matches the bracket or tag at the caret. */
  paint: (input: RefObject<HTMLTextAreaElement | null>, text: string) => ReactNode;
  /** What Enter puts in place of the selection: text for from..to, and where the caret goes from `from`. */
  enter: (text: string, from: number, to: number) => { from: number; to: number; insert: string; caret: number };
  /** A list of completions under the caret, drawn beside the frame (which clips what it holds) (#4629). */
  complete?: (input: RefObject<HTMLTextAreaElement | null>) => ReactNode;
}

interface DraftInputProps {
  id?: string;
  /** Fields that write one value (an aspect ratio's width and height) hand each the same object: they count as one
   *  control, so a save from one is no change the other's author did not see. */
  shares?: object;
  /**
   * Code (HTML, CSS, an ID or a verification code): kept exactly as typed, with no spelling check, correction or
   * capitals, in the app's code face. A multi-line field is drawn in the frame every field of code shares (CodeFrame):
   * `line` marks a line a check found a problem on, and its count shows only once the text nears the limit
   * (CODE_COUNT_AT). With `support`, the field highlights its language and Enter keeps the indentation; Tab still
   * leaves it.
   */
  code?: { line?: number; support?: CodeFieldSupport };
  /** Inside AutosaveFields: saved as the author pauses (POST_SAVE_DELAY idle, POST_SAVE_MAX_WAIT at most), still
   *  focused. A function says whether this text may be saved before the field is left (a title not yet empty). Text the
   *  field refuses (too long, or its `check`) waits for the field to be left, as it always has. */
  autosave?: boolean | ((text: string) => boolean);
  /** For a single-line field: the input type, such as "date". */
  type?: string;
  /** The most characters the project keeps for this field. The field counts against it as the author types,
   *  and text over it, typed or pasted, is kept whole and refused, with the reason beside the field. */
  limit?: number;
  /** With `limit`, for a short name: the count shows only while the field is focused, or once the text nears or
   *  passes the limit, so a list of names is not a column of counts. Long text keeps its count in view. */
  quietCount?: boolean;
  /** With `limit`, for a field a length meter sits beside (a search title, #4111): the meter says how long the text is, so
   *  the field's own count shows only once the text nears or passes the limit, never as a second reading of it. */
  metered?: boolean;
  /** With `limit`: what to say about text over it in place of its count and the shortening it needs, or undefined to
   *  say those (a Turnstile secret key pasted as the site key, which shortening would only half publish, #3683). */
  tooLong?: (text: string) => string | undefined;
  /** Where this field's text belongs in the project (a page's description, an image's alt text), so text
   *  refused for being too long, or by `check`, is kept for it while it is off screen. Without it, text too long is
   *  offered to copy when the field goes away. */
  keep?: string;
  /** With `keep`: whether what the field belongs to is still in the project. Kept text whose page, image or row is
   *  removed goes, offered to copy. */
  keepWhile?: () => boolean;
  /** With `keep`: shows the field's place again (its page's settings) once this control has gone, so text `check` refused
   *  and kept for the place is gone back to from Keep editing, the toolbar's Not saved and an export it stopped. */
  reopen?: () => void;
  /**
   * Where this field's text belongs, lasting across a reload and a reopen (a property's place, a cell's row and column),
   * for a field without `keep`: what is typed and not saved yet is kept on this computer, and comes back in this field
   * after the editor stops (lib/draft-copies.ts). A field with `keep` is kept by that place.
   */
  recover?: string;
  /** Holds a credential or a secret (a key, a password, an address with a login in it): what is typed is never kept
   *  outside the field, whatever its place. */
  noCopy?: boolean;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  value: string;
  onCommit: (v: string, edit?: PendingEdit) => unknown;
  /** Filled in with the field's DraftHandle. */
  handle?: RefObject<DraftHandle | null>;
  /** The input or textarea itself. */
  inputRef?: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  onLive?: (v: string) => void;
  /** The field put the saved value back over what was typed (a held or refused edit): whatever showed the typed text as it came should stop. */
  onRevert?: () => void;
  multiline?: boolean;
  /** A single line of text that wraps (a post's title, a table cell): all of it shows, Enter saves it as in any
   *  single-line field, and line breaks, however they arrive, become spaces. Without `multiline`, which keeps lines. */
  wrap?: boolean;
  /** Hears a paste before the field takes it: a handler that calls preventDefault puts in what was pasted itself. */
  onPaste?: (e: React.ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  className?: string;
  placeholder?: string;
  rows?: number;
  ariaLabel?: string;
  autoFocus?: boolean;
  check?: (v: string) => DraftProblem | null;
  onProblem?: (problem: DraftProblem | null) => void;
  /**
   * Hears whether the field holds text other than the saved value, and the text it shows: as it is typed, when text
   * refused for being too long is shown again, and when Escape puts the saved value back.
   */
  onDirty?: (dirty: boolean, draft: string) => void;
  /** Shows the field (its panel may be closed) before leaving the project's Keep editing returns to it. */
  reveal?: () => void;
  /** Readable, selectable and focusable, never changed (also inside LockedFields). */
  readOnly?: boolean;
  /** false for text the spelling checker should leave alone, such as code. */
  spellCheck?: boolean;
  /** The language of prose the field holds (a page's, or a wording's), so the spelling checker and screen readers read it as that. */
  lang?: string;
  /** The way the field's text runs: a right-to-left language's prose keeps its clause order as it is typed. */
  dir?: 'ltr' | 'rtl' | 'auto';
  /**
   * Prose (a text's words, a label, a title): typed in the content's language and running its way
   * (ContentLanguageContext), unless `lang` and `dir` say otherwise. 'auto' for text that may be prose or not (a text
   * property, a table cell): the content's language, running the way its own text starts, so an address, a number or
   * a reference stays left to right.
   */
  prose?: boolean | 'auto';
  /**
   * Whether the field's text says the same as the saved value, however it is laid out (rich text the project keeps in
   * its own layout). Such a value coming back never replaces what is shown, so the caret and the selection stay on the
   * words the author was on (#2170); a value that says something else still does.
   */
  sameText?: (shown: string, saved: string) => boolean;
  /** The id of a `<datalist>` whose options the single-line field suggests as it is typed. */
  list?: string;
}

/** Text input that commits on blur/Enter and keeps a local draft while focused. `onCommit` returns false when
 *  it refuses the value (its own check, such as a page with no title), so leaving the project can say so.
 *  With `check`, text it refuses is never sent: it stays in the field as an unsaved draft, its reason given to
 *  `onProblem` for beside the field, until it is corrected (checked again as it is typed), saved or discarded
 *  with Escape, instead of the saved value coming back. */
export function DraftInput(props: DraftInputProps) {
  // Another place is another field: one that keeps refused text starts afresh, with that place's own.
  return <DraftField key={props.keep ?? props.recover ?? ''} {...props} />;
}

/** What is said about text a field's check refused. */
const refusedReport = (name: string) => (name ? `What you typed in ${name} can’t be saved.` : 'Something you typed can’t be saved.');

/** Where the author started typing: the project, the text and the commit as they were then (see DraftField). */
interface DraftStart {
  base: ProjectSnapshot | null;
  value: string;
  commit: (v: string, edit?: PendingEdit) => unknown;
  ai: number;
  /** The revision a save sent as the author paused made, once this window holds it: the field holds what it saved. */
  acked?: number;
}

/**
 * Text too long for a field, refused somewhere else (an inline rename), handed to the field that keeps it: the
 * field shows it, refused and marked not saved, until it is shortened and saved or put back, as if typed there.
 */
export function keepRefusedText(keep: string, text: string, start: DraftStart, name: string, limit: number, alive?: () => boolean): void {
  const field = keptField(useStore.getState().snapshot?.workspaceKey, keep);
  keepDraft<DraftStart>(field, { text, start, name, alive });
  markDraft(keptDraftKey(field), true, tooLongReport(name, text.length, limit));
}

function DraftField({
  value,
  onCommit,
  onLive,
  onRevert,
  multiline,
  wrap,
  onPaste,
  className = 'input',
  placeholder,
  rows,
  ariaLabel,
  autoFocus,
  id,
  type,
  limit,
  quietCount,
  metered,
  code,
  tooLong: tooLongWords,
  keep,
  keepWhile,
  recover,
  noCopy,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
  check,
  onProblem,
  onDirty,
  reveal: ownReveal,
  reopen,
  handle,
  inputRef,
  readOnly: ownReadOnly,
  spellCheck,
  lang: ownLang,
  dir: ownDir,
  prose,
  autosave,
  sameText,
  list,
  shares
}: DraftInputProps) {
  const content = useContext(ContentLanguageContext);
  const lang = ownLang ?? (prose ? content?.lang : undefined);
  // Code reads left to right whichever way the editor does (#4564).
  const dir = ownDir ?? (prose && content ? (prose === 'auto' ? 'auto' : content.dir) : code ? 'ltr' : undefined);
  const readOnly = useContext(LockedFieldsContext) || !!ownReadOnly;
  const autosaving = useContext(AutosaveFieldsContext);
  // How the field is shown when it is out of sight: its own way (a section of Site settings), else its panel's.
  const panelReveal = usePanelReveal();
  const reveal = ownReveal ?? panelReveal;
  const reopenRef = useRef(reopen);
  reopenRef.current = reopen;
  // Where a copy of what is typed here is kept for a crash (lib/draft-copies.ts): only a field with a lasting place, never
  // one holding a credential or a password, read-only text, or anything inside NoDraftCopies (the post writer).
  const copiesOn = useContext(DraftCopiesContext);
  const copyPlace = copiesOn && !noCopy && type !== 'password' && !readOnly ? (keep ?? recover) : undefined;
  const copyAtRef = useRef<string | null>(null);
  // Never a place that names a credential, wherever it sits (an object's `apiKey` field, a list row's `webhookSecret`).
  copyAtRef.current = copyPlace && !unkeptKey(`field:${copyPlace}`) ? `field:${copyPlace}` : null;
  // Text this field refused, kept while it was off screen (another page was open, or the same page's settings showed in
  // another place): too long to save, or refused by `check`.
  const [field] = useState(() => (keep ? keptField(useStore.getState().snapshot?.workspaceKey, keep) : null));
  const [restored] = useState(() => (field ? keptDraft<DraftStart>(field) : undefined));
  const restoredAs = keptRefusal(restored);
  // Each control keeps its place's text as its own; a newer one (text handed over from a rename, or taken up by the
  // same field in another place) is never overwritten or dropped by a control that has gone.
  const owner = useRef(shares ?? {});
  const mine = () => !field || !keptDraft(field) || keptDraft(field)!.owner === owner.current;
  const [draft, setDraft] = useState(restored?.text ?? value);
  // Text over the limit was refused: it stays, marked as not saved, until it is shortened and saved, or the
  // saved text is put back (Escape). The project changing meanwhile never replaces it.
  const [tooLong, setTooLongState] = useState(restoredAs === 'long');
  const tooLongRef = useRef(restoredAs === 'long');
  const setTooLong = (on: boolean) => {
    tooLongRef.current = on;
    setTooLongState(on);
    if (!on && field) dropKeptDraft(field);
  };
  const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  // The field itself, kept here and handed to a parent that asked for it (`inputRef`).
  const setInput = useCallback(
    (el: HTMLInputElement | HTMLTextAreaElement | null) => {
      input.current = el as (HTMLInputElement & HTMLTextAreaElement) | null;
      if (inputRef) inputRef.current = el;
    },
    [inputRef]
  );
  const focused = useRef(false);
  const cancelled = useRef(false);
  // A field that has gone never puts a saved value back, nor clears a mark another control of its place now holds.
  const mounted = useRef(true);
  // Report an uncommitted edit to the toolbar, so it never says "Saved" over text that is still a draft. A field
  // that keeps refused text marks it under its place, so the mark outlives the control while the text is kept.
  const generatedKey = useId();
  const draftKey = field ? keptDraftKey(field) : generatedKey;
  const mark = (on: boolean, note?: string) => markDraft(draftKey, on, note);
  // A commit the project rejects (an empty title) leaves the stored value unchanged: show it again.
  const valueRef = useRef(value);
  valueRef.current = value;
  // What the author started from, recorded at the first keystroke: the text, the project, and the commit
  // as they were then. If the AI ran while they typed, the edit is built from exactly that and checked
  // against it before it is applied (at once when the AI is idle), so it never lands on a field or value
  // the AI changed meanwhile. Otherwise it is applied now, built from the field as it is now, but only while
  // the field still holds what it held when typing began: one changed somewhere else meanwhile (its file
  // saved outside the app) keeps both versions for the author to choose between. A field nobody typed in
  // commits nothing. Text the project refused stays a draft, start and all.
  const startedAt = useRef<DraftStart | null>(restored?.start ?? null);
  // What the text is for, as History would name the edit, worked out at the first keystroke: by the time it is offered
  // back (the field went away, a live session ended), the element or page it named may be what went.
  const labelAt = useRef<string | null>(null);
  // Refused text taken up on mount, until the project's value has first been read against it.
  const restoringRef = useRef(restoredAs === 'check');
  // Text read back after the editor stopped (lib/draft-copies.ts), put back in this field and not typed in since: it stays
  // as it is, unsaved, until the author types in it or saves (Cmd/Ctrl+S); leaving the field sends nothing.
  const recoveredRef = useRef(false);
  // Whether this control keeps the copy of its place's text: one control never lets go of another's.
  const holdsCopy = useRef(false);
  /**
   * Keep a copy of what this field holds that the project does not have yet, or let it go once it holds nothing more:
   * with `sent`, only once what was just sent has landed (a save queued behind another is still only in this window).
   * Text that carries a credential (a web address with a password in it) is never kept.
   */
  const syncCopy = (sent?: boolean) => {
    const at = copyAtRef.current;
    if (!at || !mounted.current) return;
    const from = startedAt.current;
    const text = draftRef.current;
    if (!from?.base || cancelled.current || text === from.value || holdsCredential(text) || holdsCredential(from.value)) {
      if (holdsCopy.current) {
        if (sent) dropDraftCopyLater(at, takenIn(text));
        else dropDraftCopy(at);
      }
      holdsCopy.current = false;
      return;
    }
    holdsCopy.current = true;
    const el = input.current;
    keepDraftCopy(from.base.workspaceKey, at, {
      label: labelAt.current ?? unsentLabel(el, nameRef.current || (el ? fieldName(el, ariaLabel) : '')),
      text,
      base: from.value,
      revision: from.base.revision
    });
  };
  const forget = (sent?: boolean): null => {
    startedAt.current = null;
    recoveredRef.current = false;
    syncCopy(sent);
    return null;
  };
  // Text `check` refused, kept as a draft after the field was left (or by another control of its place), and the reason
  // shown for it.
  const kept = useRef(restoredAs === 'check');
  // Text the project refused while it was being left, or again after that (see keepAfterRefusal).
  const projectRefused = useRef(false);
  const shown = useRef<DraftProblem | null>(null);
  const showProblem = (p: DraftProblem | null) => {
    if (p?.message === shown.current?.message && p?.suggestion === shown.current?.suggestion) return;
    shown.current = p;
    onProblem?.(p);
  };
  const release = () => {
    // Text its check refused, kept for its place, is settled too (unless a newer control of the place keeps it).
    if (kept.current && field && keptRefusal(keptDraft(field)) === 'check' && mine()) dropKeptDraft(field);
    kept.current = false;
    showProblem(null);
    retainRefused(draftKey, null);
  };
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const sameTextRef = useRef(sameText);
  sameTextRef.current = sameText;
  const onRevertRef = useRef(onRevert);
  onRevertRef.current = onRevert;
  /** Show the saved value, unless what is shown already says the same. */
  const showSaved = (saved: string) => {
    if (draftRef.current !== saved && !sameTextRef.current?.(draftRef.current, saved)) setDraft(saved);
  };
  // A field follows the project until the author types in it, focused or not, so typing always starts
  // from what the project holds. Text refused for being too long stays whatever the project does meanwhile.
  // Refused text it keeps stays while the saved value changes under it (an undo, the AI), until the project
  // holds that very text.
  useEffect(() => {
    if (recoveredRef.current && startedAt.current) {
      // The project holds the text put back by now (saved somewhere else): nothing is left to keep.
      if (draftRef.current === value) {
        refusedLast.current = false;
        forget();
        mark(false);
        return;
      }
      // Changed under it before the author took it up: it goes back to be looked at, and the field shows what is saved.
      if (value !== startedAt.current.value) {
        if (holdsCopy.current && copyAtRef.current) reviewDraftCopy(copyAtRef.current);
        holdsCopy.current = false;
        refusedLast.current = false;
        forget();
        mark(false);
        showSaved(value);
      }
      return;
    }
    if (tooLongRef.current) return;
    if (kept.current && startedAt.current) {
      if (draftRef.current === value) {
        forget();
        release();
        mark(false);
        return;
      }
      // The saved value it was refused against is gone, and the refusal beside the field says what is saved
      // instead: the edit that corrects it starts from that. Text already corrected shows no saved value, so it
      // keeps its start, and a change made meanwhile is still caught as one. Refused text taken up from another
      // control of its place starts from what is saved now too, when that changed while it was away (an undo); and
      // what is kept for the place follows, so the control that shows it next starts there as well.
      const restoring = restoringRef.current;
      restoringRef.current = false;
      if (shown.current || (restoring && startedAt.current.value !== value && !!check?.(draftRef.current))) {
        startedAt.current = { base: useStore.getState().snapshot, value, commit: onCommit, ai: aiActivity() };
        if (field) stash(draftRef.current, startedAt.current, 'check');
        syncCopy();
      }
      return;
    }
    restoringRef.current = false;
    // Text the project refused while it was being left stays too, until the project holds that very text: sent again,
    // it is still checked against where typing began, so a change made somewhere else meanwhile is never written over.
    if (projectRefused.current && startedAt.current) {
      if (draftRef.current === value) {
        projectRefused.current = false;
        forget();
        release();
        mark(false);
      }
      return;
    }
    // A field that saved as the author paused, with nothing typed since, follows a change made after that save.
    const at = startedAt.current;
    if (
      focused.current &&
      at?.acked !== undefined &&
      !inflight.current &&
      draftRef.current === at.value &&
      (useStore.getState().snapshot?.revision ?? 0) > at.acked
    )
      forget();
    if (!focused.current) forget();
    if (!startedAt.current) showSaved(value);
  }, [value]);
  useEffect(() => onDirty?.(draft !== value, draft), [draft, value, onDirty]);
  useEffect(() => syncCopy(), [draft]); // eslint-disable-line react-hooks/exhaustive-deps
  // Text once refused is checked again as it is corrected and as the project changes (the translations it named
  // unlinked, or linked again): its reason comes and goes with it.
  useEffect(() => {
    const el = input.current;
    if (!kept.current || !check || !el) return;
    const p = draftRef.current === valueRef.current ? null : check(draftRef.current);
    showProblem(p);
    if (p) retainRefused(draftKey, named(el), revealable(el, reveal, draftKey));
    else retainRefused(draftKey, null);
  });
  const aiRan = (from: { ai: number }) => !!useStore.getState().snapshot?.aiBusy || aiActivity() !== from.ai;
  /** A commit that must be sent is being made (the handle's `always`). */
  const stepping = useRef(false);
  /** Commit what was typed; returns what the commit returned (false: the project refused it; TOO_LONG: the
   *  text is over the limit and was not sent). `refused` hears if the project refuses it once it is sent. */
  const commit = (text: string, refused?: () => void): unknown => {
    const from = startedAt.current;
    // A save sent as the author paused that has not come back yet stands for nothing here: what the field is left with
    // is sent as leaving sends it (the same text again too), so saving and leaving follow it and hear if it is refused.
    const pending = inflight.current;
    inflight.current = null;
    if (!from || (text === from.value && !pending && !stepping.current)) {
      // Left as it was last saved, but the project has moved on since (a change made elsewhere while the field held other
      // text): the field shows what the project holds now, so typing in it again starts from what the author sees.
      const snap = useStore.getState().snapshot;
      if (from?.acked !== undefined && snap && snap.revision > from.acked) showSaved(valueRef.current);
      return forget();
    }
    if (limit !== undefined && text.length > limit) return TOO_LONG;
    // Text refused for being too long is corrected in the field as it is shown now (the AI chose another picture
    // meanwhile, say): once the AI is idle the edit is built from that, and still checked against where typing began.
    // While it still runs, stopping it takes the project back there, so the edit is built from that instead.
    const build = tooLongRef.current && !useStore.getState().snapshot?.aiBusy ? onCommit : from.commit;
    const result = aiRan(from)
      ? commitDraft(from.base, () => build(text), text, { check: true, control: owner.current, refused })
      : commitDraft(from.base, () => onCommit(text), text, { control: owner.current, refused, coalesce: coalesce() });
    if (result !== false) forget(true);
    return result;
  };
  // Saving as the author pauses (AutosaveFields): one wait restarted by each keystroke, and one that is not, so text typed
  // without a pause is saved too. The saves of one visit to the field are one undo step, with its saving as it is left.
  const autosaveOn = !!autosave && !!autosaving && !readOnly;
  const timers = useRef<{ idle?: ReturnType<typeof setTimeout>; most?: ReturnType<typeof setTimeout> }>({});
  const stopAutosave = () => {
    clearTimeout(timers.current.idle);
    clearTimeout(timers.current.most);
    timers.current = {};
  };
  const visit = useRef(0);
  const coalesce = () => (autosaveOn ? `${generatedKey}:${visit.current}` : undefined);
  const composing = useRef(false);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  /** The save sent as the author paused that has not come back yet: one at a time, the next waits for it. */
  const inflight = useRef<{ text: string } | null>(null);
  /** Save what is typed now, the caret still in the field: built as leaving the field would build it, and sent only when
   *  leaving would send it without a word (tentative: a conflict or a refusal is dropped, for leaving to answer). */
  const saveIdle = () => {
    stopAutosave();
    const from = startedAt.current;
    const text = draftRef.current;
    if (
      inflight.current ||
      !autosaveOn ||
      !mounted.current ||
      !focused.current ||
      cancelled.current ||
      composing.current ||
      !from ||
      text === from.value
    )
      return;
    // Text still too long waits; text shortened since it was refused saves like any other.
    if (kept.current || projectRefused.current || (limit !== undefined && text.length > limit) || check?.(text)) return;
    if (typeof autosave === 'function' && !autosave(text)) return;
    // Typed while the AI ran: held and checked as it is left, never saved part way. Nor while the project is being left,
    // which leaves the field itself.
    if (aiRan(from) || isSettling() || isLeaving()) return;
    // From now on the field's text is what was sent: leaving with it again sends nothing more, and leaving with what it
    // held before (typed back meanwhile) sends that.
    const sent: DraftStart = { ...from, value: text, acked: undefined };
    startedAt.current = sent;
    const token = { text };
    inflight.current = token;
    /** Nothing more to send for this text (written, or the project already held it): the field is clean. */
    const clean = () => {
      if (draftRef.current !== text) return;
      if (tooLongRef.current) setTooLong(false);
      mark(false);
      syncCopy();
      autosaving?.saved?.();
    };
    const done = () => {
      if (inflight.current !== token) return;
      inflight.current = null;
      // Typed on while it was on its way: saved in turn. Text the project refused is not sent again until it changes.
      if (focused.current && startedAt.current && draftRef.current !== text && draftRef.current !== startedAt.current.value)
        scheduleAutosave();
    };
    const saved = (revision: number) => {
      // Once this window holds the project as the save left it, typing on is checked against that: the field's own save
      // is not a change made somewhere else, and the edit is built from the entry as it is now. The text stays as typed
      // (a space at its end the project trims) until the field is left.
      const settle = () => {
        if (startedAt.current !== sent || !mounted.current) return true;
        const snap = useStore.getState().snapshot;
        if (sent.base && snap) {
          if (snap.workspaceKey !== sent.base.workspaceKey) return true;
          if (snap.revision < revision) return false;
          // Something else was saved after it too: the field, if nothing was typed since, shows what the project holds
          // and starts again from there; typing on stays checked from where it began.
          if (snap.revision > revision) {
            if (draftRef.current === text) {
              forget();
              showSaved(valueRef.current);
              clean();
            }
            return true;
          }
        }
        startedAt.current = { ...sent, base: snap, commit: onCommitRef.current, ai: aiActivity(), acked: snap?.revision ?? revision };
        clean();
        return true;
      };
      if (settle()) return;
      const stop = useStore.subscribe(() => settle() && stop());
    };
    const refused = () => {
      if (inflight.current !== token) return;
      // Still being typed in (or back in it): not saved, and sent again as it is left.
      if (mounted.current && focused.current) {
        if (startedAt.current === sent || !startedAt.current) startedAt.current = from;
        mark(true);
        syncCopy();
        return;
      }
      // Left with this very text while it was on its way, which sent nothing: sent now, answered as leaving answers it.
      commitDraft(sent.base, () => onCommitRef.current(text), text, {
        control: owner.current,
        refused: mounted.current ? whenRefused(text, from) : undefined
      });
    };
    const result = commitDraft(from.base, () => onCommitRef.current(text), text, {
      control: owner.current,
      coalesce: coalesce(),
      saved,
      refused,
      tentative: true
    });
    if (result instanceof Promise) {
      // Sent: the project has it once it lands (a refusal keeps the copy again).
      syncCopy(true);
      void result.finally(done);
    } else {
      // Refused by the field's own rule: it waits for the field to be left. Nothing to write (the project holds this text
      // already, as it keeps it): clean.
      if (result === false) {
        startedAt.current = from;
        syncCopy();
      } else {
        // The project holds it already: as good as a save of it, so a change made after this follows into the field.
        startedAt.current = { ...sent, acked: useStore.getState().snapshot?.revision ?? 0 };
        clean();
      }
      done();
    }
  };
  const saveIdleRef = useRef(saveIdle);
  saveIdleRef.current = saveIdle;
  const scheduleAutosave = () => {
    if (!autosaveOn) return;
    clearTimeout(timers.current.idle);
    timers.current.idle = setTimeout(() => saveIdleRef.current(), POST_SAVE_DELAY);
    timers.current.most ??= setTimeout(() => saveIdleRef.current(), POST_SAVE_MAX_WAIT);
  };
  useEffect(() => stopAutosave, []);
  // A field removed while the author is typing in it and the AI ran (it removed the page the field belongs
  // to, so the panel moved on) keeps what was typed, checked before it is applied. Removed any other way (a
  // file saved outside the app removed its page), what was typed is offered to copy: nothing is written for a
  // field that is no longer there. Text too long to save, focused or not, stays with the field's place when it
  // has one (another page was opened), and is offered to copy when it has none.
  const nameRef = useRef(restored?.name ?? '');
  // What text over the limit is reported as: the field's own words for it, else its length against the limit.
  const longWords = useRef(tooLongWords);
  longWords.current = tooLongWords;
  const longReport = (text: string) => tooLongReport(nameRef.current, text.length, limit!, longWords.current?.(text));
  // Kept as soon as it is refused and kept current as it is edited, so a control of the same place that comes up
  // before this one has gone (the field moved into a group) finds it too.
  const stash = (text: string, start: DraftStart, refused?: 'check') =>
    field &&
    keepDraft<DraftStart>(field, {
      text,
      start,
      name: nameRef.current,
      alive: keepWhile,
      owner: owner.current,
      ...(refused ? { refused } : {})
    });
  // What this field holds that the project does not have yet, for a project taken away without a settle (a live session
  // that ends while the guest types) to offer back to copy. Reading it commits nothing.
  useEffect(
    () =>
      registerUnsent(() => {
        const from = startedAt.current;
        const text = draftRef.current;
        if (!from || cancelled.current || text === from.value) return null;
        const el = input.current;
        return {
          key: field ?? generatedKey,
          label: labelAt.current ?? unsentLabel(el, nameRef.current || (el ? fieldName(el, ariaLabel) : '')),
          text
        };
      }),
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const discardRef = useRef<() => void>(() => undefined);
  /**
   * Take back text typed here before the editor stopped (lib/draft-copies.ts), when the field still holds exactly what
   * typing began from, at the same revision: shown again, unsaved, as it was. Already saved, it is let go; typed against
   * anything else, it stays to be looked at in its notice and the field shows what is saved. Never over typing begun here.
   */
  const takeUp = () => {
    const at = copyAtRef.current;
    if (!at || !mounted.current || startedAt.current || tooLongRef.current || kept.current || projectRefused.current) return;
    const found = recoveredDraftCopy(at);
    const snap = useStore.getState().snapshot;
    if (found?.state !== 'waiting' || !snap) return;
    const c = found.copy;
    if (c.text === valueRef.current) return settleDraftCopy(at);
    if (c.base !== valueRef.current || c.revision !== snap.revision) return reviewDraftCopy(at);
    takeDraftCopy(at, () => discardRef.current());
    holdsCopy.current = true;
    startedAt.current = { base: snap, value: valueRef.current, commit: onCommitRef.current, ai: aiActivity() };
    labelAt.current = c.label;
    recoveredRef.current = true;
    // Still a draft when the author comes back to it, as refused text is (see onFocus).
    refusedLast.current = true;
    draftRef.current = c.text;
    setDraft(c.text);
    mark(true);
  };
  useEffect(() => {
    mounted.current = true;
    // Text found for this place on mount is this control's to keep from now on, unless the project already holds it
    // (an undo put that very text back while it was away): then it is settled, and nothing is kept.
    const found = field ? keptDraft<DraftStart>(field) : undefined;
    if (field && restored && found) {
      if (tooLongRef.current || kept.current) keepDraft<DraftStart>(field, { ...found, owner: owner.current });
      else if (found.owner === restored.owner) dropKeptDraft(field);
    }
    // Text typed here before the editor stopped comes back, now or once it has been read back.
    takeUp();
    const stopTaking = onDraftCopiesChange(() => takeUp());
    return () => {
      stopTaking();
      mounted.current = false;
      retainRefused(draftKey, null);
      const at = copyAtRef.current;
      // Put back after the editor stopped and never taken up: it waits, unsaved, for this field's next showing.
      if (recoveredRef.current) {
        if (at && holdsCopy.current) returnDraftCopy(at);
        if (!field || mine()) markDraft(draftKey, false);
        return;
      }
      const from = startedAt.current;
      const text = draftRef.current;
      const over = limit !== undefined && text.length > limit;
      const snap = useStore.getState().snapshot;
      const open = !!from?.base && !cancelled.current && text !== from.value && snap?.workspaceKey === from.base.workspaceKey;
      // What the field belonged to was removed (its page, image or row): nothing is kept for a place that has gone. Not
      // while the AI runs: what it removed comes back if it is stopped, and the check waits for the run to end.
      const gone = !!field && !!keepWhile && !snap?.aiBusy && !keepWhile();
      const refused = tooLongRef.current || kept.current;
      const fate = field ? keptOnLeave({ open, gone, over, tooLong: tooLongRef.current, checked: kept.current, mine: mine() }) : null;
      // Its copy for a crash goes once what it sent has landed, unless the text was not saved: kept for its place, or only
      // offered to copy just below. (An editor that failed writes nothing more, so this takes nothing from its reload.)
      const letGo = () => {
        if (at && holdsCopy.current && (!field || mine())) dropDraftCopyLater(at, takenIn(text));
      };
      // Not saved, and offered to copy as the field goes: its copy waits for the field's next showing (now, or after a
      // crash), which takes it back while the project still holds what typing began from; its notice can discard it.
      const wait = () => {
        if (at && holdsCopy.current && (!field || mine())) returnDraftCopy(at);
      };
      // Too long to save, or refused and shortened but not saved yet: it stays with the field's place.
      if (fate === 'long') {
        stash(text, from!);
        markDraft(draftKey, true, over ? longReport(text) : unsavedReport(nameRef.current));
        return;
      }
      // Refused by its check: it stays with the field's place too, still not saved, and leaving the project says why, and
      // goes back to the place when it can be shown again.
      if (fate === 'check') {
        stash(text, from!, 'check');
        markDraft(draftKey, true);
        const back = reopenRef.current;
        retainRefused(draftKey, refusedReport(nameRef.current), back ? reopenable(draftKey, back, keepWhile) : undefined);
        return;
      }
      // Refused text a newer control of the same place has taken up is that control's.
      if (open && field && !gone && (over || refused) && !mine()) return letGo();
      // Refused text kept for a place that has gone was offered to copy as it went, unless it was kept only after that
      // (the field left as its page went): then it is offered here.
      const offered = gone && refused && !keptDraft(field!);
      // Kept text this field held is settled; text kept by another control of the same place is left to it.
      if (fate === 'drop') dropKeptDraft(field!);
      if (!field || !keptDraft(field)) markDraft(draftKey, false);
      // Refused by its check with no place to keep it, and left before it went (the selection changed): offered to copy.
      const dropped = refused && !field && !focused.current;
      if (offered) return wait();
      if (!open || !(focused.current || over || (gone && refused) || dropped || projectRefused.current)) return letGo();
      // Named with the page it was typed on: the element it belonged to may be what went.
      const copy = copyTextAction(text, labelAt.current ?? unsentLabel(null, nameRef.current));
      if (over) toast(`${longReport(text)} The field went away, so copy it to keep it.`, 'error', copy);
      else if (gone && refused && text.trim()) toast(goneReport(nameRef.current), 'error', copy);
      else if (dropped) toast(`${refusedReport(nameRef.current)} The field went away, so copy it to keep it.`, 'error', copy);
      else if (aiRan(from!)) {
        commitDraft(from!.base, () => from!.commit(text), text, { check: true, control: owner.current });
        return letGo();
      } else if (text.trim()) toast('What you were typing was not saved, because the field went away.', 'error', copy);
      else return letGo();
      wait();
    };
  }, []);
  // Each focus or keystroke starts a new edit: putting the saved value back for an earlier one must not
  // overwrite it. And text held back while the project was being left (Keep editing) is still a draft.
  const edit = useRef(0);
  const held = useRef(false);
  const refusedLast = useRef(!!restored);
  const named = (el: HTMLInputElement | HTMLTextAreaElement) => refusedReport(fieldName(el, ariaLabel));
  /** The project refused text while it was being left, or again after that (its folder moved, so it is read-only now):
   *  the text stays, marked as not saved, from where typing began. Leaving again sends it again and asks again when it
   *  is refused, leaving the project with it unfocused asks too, and the field going away offers it to copy. */
  const keepAfterRefusal = (text: string, from: DraftStart) => {
    const el = input.current;
    // The field went while its text was being sent: offered to copy, while the project it was typed in is still open.
    if (!mounted.current || !el) {
      // Its copy waits for the field's next showing, which takes it back while the project still holds what it began from.
      const at = copyAtRef.current;
      if (at && from.base && text !== from.value && !holdsCredential(text)) {
        orphanDraftCopy(from.base.workspaceKey, at, {
          label: labelAt.current ?? unsentLabel(null, nameRef.current),
          text,
          base: from.value,
          revision: from.base.revision
        });
      }
      if (text.trim() && useStore.getState().snapshot?.workspaceKey === from.base?.workspaceKey)
        toast(
          `${refusedReport(nameRef.current)} The field went away, so copy it to keep it.`,
          'error',
          copyTextAction(text, labelAt.current ?? unsentLabel(null, nameRef.current))
        );
      return;
    }
    // The project holds that very text by now: nothing is left to keep.
    if (text === valueRef.current) return;
    // Typed on meanwhile: the newer text is the field's, and one started from the refused text starts where it began.
    if (draftRef.current !== text) {
      if (startedAt.current?.value === text) startedAt.current = from;
      return;
    }
    projectRefused.current = true;
    refusedLast.current = true;
    startedAt.current ??= from;
    mark(true);
    syncCopy();
    retainRefused(draftKey, named(el), revealable(el, reveal, draftKey));
  };
  /** Hears whether the project refuses `text`, sent from `from`: refused while the project is being left, or again
   *  after that, it stays (see keepAfterRefusal); otherwise the saved value comes back, as for any refused change. */
  const whenRefused = (text: string, from: DraftStart | null) => {
    const again = projectRefused.current;
    projectRefused.current = false;
    return () => {
      if (from && (again || isLeaving())) keepAfterRefusal(text, from);
    };
  };
  /** Leave the field with this text: commit it, or (refused) say so; the saved value comes back after, unless
   *  `check` refused it or it is too long to save, which keeps it. */
  const leave = (text: string, el: HTMLInputElement | HTMLTextAreaElement) => {
    // Put back after the editor stopped and not typed in: leaving sends nothing, so a click on its notice's Discard never
    // saves it first. An explicit save does (not leaving the project, which asks about it instead).
    if (recoveredRef.current && !(isSettling() && !isLeaving())) {
      mark(true);
      return;
    }
    const from = startedAt.current;
    const problem = check && from && text !== from.value ? check(text) : null;
    if (problem) {
      // Nothing is sent: the text stays, unsaved, with its reason beside it, until it is corrected or discarded.
      edit.current++;
      kept.current = true;
      refusedLast.current = true;
      held.current = false;
      // Kept for its place at once, so the same field shown elsewhere next (even in the same render) finds it.
      nameRef.current = fieldName(el, ariaLabel);
      stash(text, from!, 'check');
      mark(true);
      showProblem(problem);
      retainRefused(draftKey, named(el), revealable(el, reveal, draftKey));
      reportRefused(named(el), draftKey, revealable(el, reveal, draftKey));
      return;
    }
    const result = commit(text, whenRefused(text, from));
    // Too long to save: the whole text stays, marked as not saved, for the author to shorten. Nothing is put
    // back, now or once leaving the project is decided.
    if (result === TOO_LONG) {
      nameRef.current = fieldName(el, ariaLabel);
      const report = longReport(text);
      refusedLast.current = true;
      setTooLong(true);
      stash(text, startedAt.current!);
      mark(true, report);
      reportRefused(report, draftKey, el);
      return;
    }
    if (tooLongRef.current) setTooLong(false);
    const refused = result === false;
    refusedLast.current = refused;
    if (!refused) release();
    // While the project is being left, refused text stays a draft until the author decides about it.
    held.current = isSettling();
    mark(refused && held.current);
    if (refused) reportRefused(named(el), draftKey, el);
    // The saved value comes back once the change has landed or been refused: until then the field shows what was
    // typed, never the value from before it. While the project is being left, the typed text stays until the author
    // decides, so Keep editing returns to it intact; refused then, it stays after that too.
    const at = edit.current;
    afterLanding(() =>
      setTimeout(() => {
        if (!mounted.current || focused.current || edit.current !== at || projectRefused.current) return;
        held.current = false;
        mark(false);
        forget();
        // Text that was typed and not kept (held or refused) was shown as it came (a live preview): that preview is
        // told it is gone, as the field puts the saved value back.
        if (draftRef.current !== valueRef.current) onRevertRef.current?.();
        showSaved(valueRef.current);
      }, 400)
    );
  };
  /** Revert: what was typed goes, the saved text is back, and a blur that follows commits nothing. Text kept for being
   *  too long or refused by the check goes too, with its mark. */
  const discard = () => {
    // Text of its place a newer control has taken up is that control's: only this one's own text goes, and the kept
    // text, its reason and its mark stay with the other.
    const theirs = !!field && !mine();
    // Whatever showed the typed text as it came (a live preview) is told it is gone, as the saved text comes back.
    if (draftRef.current !== valueRef.current) onRevertRef.current?.();
    stopAutosave();
    inflight.current = null;
    forget();
    if (theirs) {
      kept.current = false;
      shown.current = null;
      onProblem?.(null);
      tooLongRef.current = false;
      setTooLongState(false);
    } else {
      release();
      if (tooLongRef.current) setTooLong(false);
    }
    held.current = false;
    refusedLast.current = false;
    projectRefused.current = false;
    draftRef.current = valueRef.current;
    setDraft(valueRef.current);
    const el = input.current;
    if (focused.current && el) {
      cancelled.current = true;
      el.blur();
    } else if (!theirs) mark(false);
  };
  discardRef.current = discard;
  if (handle)
    handle.current = {
      discard,
      commit: (text, opts) => {
        const el = input.current;
        if (!el) return;
        // Still in the field (a click that took no focus): leave it first, as moving to the button would have. A step
        // made in place replaces what was typed, so that is never saved on its own first.
        if (focused.current && !opts?.inPlace) el.blur();
        recoveredRef.current = false;
        startedAt.current ??= { base: useStore.getState().snapshot, value: draftRef.current, commit: onCommit, ai: aiActivity() };
        edit.current++;
        draftRef.current = text;
        setDraft(text);
        // `always`: sent even when it matches what the field shows, since an earlier step still saving would otherwise stand.
        stepping.current = !!opts?.always;
        leave(text, el);
        stepping.current = false;
        // The button that did this goes with the problem it fixed: focus stays with the field.
        el.focus();
      },
      commitNow: (text) => {
        const from = startedAt.current ?? {
          base: useStore.getState().snapshot,
          value: valueRef.current,
          commit: onCommit,
          ai: aiActivity()
        };
        // Nothing to save: the project holds this text already, in its own layout or in this one.
        if (text === from.value || (!startedAt.current && sameTextRef.current?.(text, valueRef.current))) return forget();
        const edit: PendingEdit = { operations: [], separate: true };
        const refused = whenRefused(text, from);
        const result = aiRan(from)
          ? commitDraft(from.base, () => from.commit(text, edit), text, { check: true, control: owner.current, refused })
          : commitDraft(from.base, () => onCommit(text, edit), text, { control: owner.current, refused });
        if (result !== false) {
          forget(true);
          mark(false);
        }
        return result;
      }
    };
  const note =
    limit !== undefined ? limitNote(draft.length, limit, tooLong, draft.length > limit ? tooLongWords?.(draft) : undefined) : null;
  // A box of code: its count is only there (to see and to hear) once the text nears the limit.
  const codeBox = !!code && !!multiline && !wrap;
  const nearLimit = !!note && (note.over || draft.length >= limit! * CODE_COUNT_AT);
  const counted = !!note && (!codeBox || nearLimit) && (!metered || nearLimit);
  const noteId = `${generatedKey}-limit`;
  const common = {
    ref: setInput,
    value: draft,
    readOnly: readOnly || undefined,
    'aria-readonly': readOnly || undefined,
    spellCheck: code ? false : spellCheck,
    autoCorrect: code ? 'off' : undefined,
    autoCapitalize: code ? 'off' : undefined,
    lang,
    dir,
    placeholder,
    'aria-label': ariaLabel,
    'aria-describedby': [describedBy, counted ? noteId : null].filter(Boolean).join(' ') || undefined,
    'aria-invalid': invalid || note?.over || undefined,
    id,
    autoFocus,
    // Left by the store before the Inspector shows something else (see leaveInspectorField).
    'data-draft-field': '',
    // Refused as too long and still here, not saved: what something about to leave the field's view looks for.
    'data-too-long': tooLong || undefined,
    onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      focused.current = true;
      nameRef.current = fieldName(e.currentTarget, ariaLabel);
      edit.current++;
      visit.current++;
      // Back in a field whose text was refused, or held back while leaving (Keep editing): still a draft.
      if ((held.current || refusedLast.current) && draft !== valueRef.current) mark(true);
      else forget();
    },
    onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      focused.current = false;
      stopAutosave();
      if (cancelled.current) {
        cancelled.current = false;
        mark(false);
        return;
      }
      leave(draft, e.currentTarget);
    },
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      edit.current++;
      // Text put back after the editor stopped, typed in: an ordinary draft from now on, saved as the field is left.
      recoveredRef.current = false;
      if (!startedAt.current) labelAt.current = unsentLabel(e.currentTarget, fieldName(e.currentTarget, ariaLabel));
      startedAt.current ??= { base: useStore.getState().snapshot, value: draft, commit: onCommit, ai: aiActivity() };
      // Text that arrived with line breaks (dropped, or put in by an input method) is one line before anything reads
      // it, and the caret stays where the author was rather than going to the end.
      const raw = e.target.value;
      const text = wrap ? oneLine(raw) : raw;
      if (text !== raw) {
        const at = Math.min(oneLine(raw.slice(0, e.target.selectionStart ?? raw.length)).length, text.length);
        e.target.value = text;
        e.target.setSelectionRange(at, at);
      }
      setDraft(text);
      draftRef.current = text;
      mark(text !== value);
      composing.current = (e.nativeEvent as InputEvent).isComposing === true;
      if (!composing.current) scheduleAutosave();
      // A suggestion chosen from the field's list (`list`) is a whole answer: it is saved as it is picked, not on a second Enter.
      if (list && (e.nativeEvent as InputEvent).inputType === 'insertReplacementText') {
        const input = e.target;
        setTimeout(() => input.blur(), 0);
      }
      if (tooLongRef.current) stash(text, startedAt.current);
      else if (kept.current) stash(text, startedAt.current, 'check');
      onLive?.(text);
    },
    // Pasted line breaks become spaces where the text lands, so the caret stays where it should.
    onPaste:
      wrap || onPaste
        ? (e: React.ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            if (readOnly) return;
            onPaste?.(e);
            if (e.defaultPrevented || !wrap) return;
            const text = e.clipboardData.getData('text/plain');
            if (!/[\r\n\u2028\u2029]/.test(text)) return;
            e.preventDefault();
            document.execCommand('insertText', false, oneLine(text));
          }
        : undefined,
    // A word an input method is still composing is saved once it is chosen.
    onCompositionStart: () => {
      composing.current = true;
    },
    onCompositionEnd: () => {
      composing.current = false;
      scheduleAutosave();
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        // The key is spent on the field (a dialog around it reads that and stays open); the next Escape, with nothing
        // being edited, closes it.
        e.preventDefault();
        discard();
      }
      if (e.key === 'Enter' && (!multiline || wrap || e.metaKey || e.ctrlKey)) {
        // Blur is the single commit path, so one Enter makes one edit.
        e.preventDefault();
        (e.target as HTMLElement).blur();
      } else if (e.key === 'Enter' && codeBox && code.support && !readOnly && !e.altKey) {
        e.preventDefault();
        const el = e.target as HTMLTextAreaElement;
        const typed = code.support.enter(el.value, el.selectionStart, el.selectionEnd);
        el.setSelectionRange(typed.from, typed.to);
        // Inserted as typing is, so the field hears it and the textarea's own Undo takes it back.
        document.execCommand('insertText', false, typed.insert);
        el.setSelectionRange(typed.from + typed.caret, typed.from + typed.caret);
      }
    }
  };
  const control = codeBox ? (
    <textarea className="code-input" rows={rows} {...common} />
  ) : multiline || wrap ? (
    <textarea className={className === 'input' ? 'textarea' : className} rows={rows ?? (wrap ? 1 : 3)} {...common} />
  ) : (
    <input className={code ? `${className} code` : className} type={type} list={list} {...common} />
  );
  const count = note && (!metered || nearLimit) && (
    <div
      className={`field-count${note.over ? ' field-error' : quietCount && !tooLong && draft.length < limit! * 0.8 ? ' quiet' : ''}`}
      id={noteId}
    >
      {note.text}
    </div>
  );
  // Code's frame holds its count in its foot, near the limit; over it, the count is the error sentence under the frame.
  // Always wrapped the same way, so the field is not remounted (and focus lost) when the count comes or goes.
  if (codeBox)
    return (
      <span className="code-counted">
        <CodeFrame
          input={input}
          text={draft}
          rows={rows}
          mark={code.line}
          status={readOnly ? 'Read-only' : undefined}
          readOnly={readOnly}
          count={counted && !note?.over ? count : null}
          paint={code.support?.paint(input, draft)}
        >
          {control}
        </CodeFrame>
        {note?.over && count}
        {!readOnly && code.support?.complete?.(input)}
        {/* Said once as the text goes over the limit, by a paste or typing, without leaving the field: the count's
            changing sentence describes the field from then on. */}
        <span className="sr-only" role="status">
          {note?.over ? `Too long to save. This field holds up to ${groupedCount(limit!)} characters.` : ''}
        </span>
      </span>
    );
  if (!note) return control;
  // The count sits inside the field, so a hint under it stays with it (#1186). A box keeps it in a footer inside its
  // border, below the text's scroll area, so no line ever passes under it; a single line keeps it at its right end,
  // in padding the text never enters. Over the limit it is the error sentence under the field. Always wrapped the same
  // way, so the field is not remounted (and focus lost) when the count changes place.
  const box = multiline && !wrap;
  const room = { '--count-ch': limitNote(limit!, limit!, false).text.length, '--field-rows': limit! >= 300 ? 4 : 3 } as CSSProperties;
  // The box's footer is inside its border but outside the textarea: pressing there keeps the caret in the text, as
  // pressing anywhere else in a field does, rather than leaving the field (which saves it). The grip, in the corner
  // right of the count, still resizes a box that can be resized.
  const holdFocus = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const grip = getComputedStyle(e.currentTarget).resize !== 'none' && e.clientX > r.right - 22 && e.clientY > r.bottom - 22;
    if (e.target !== e.currentTarget || grip || !input.current || input.current.disabled) return;
    e.preventDefault();
    input.current.focus();
  };
  return (
    <span className={`field-counted${box ? ' box' : ''}`} style={room}>
      {box ? (
        <span className="field-frame" onMouseDown={holdFocus}>
          {control}
          {!note.over && count}
        </span>
      ) : (
        control
      )}
      {(!box || note.over) && count}
    </span>
  );
}

const HELD_LABELS: Record<HeldAction, string> = {
  'save-now': 'Save now',
  'stop-apply': 'Undo the AI’s changes and apply my edit',
  apply: 'Apply my edit',
  replace: 'Replace with my edit',
  copy: 'Copy text',
  retry: 'Try again',
  discard: 'Discard',
  dismiss: 'Dismiss'
};
/** Where focus was before it came into the notices (Toasts records it), for a notice that goes with focus in it. */
let noticesCameFrom: HTMLElement | null = null;

/** The cards of text kept from a live session, shown from the status bar's button, which names them by this ID. */
export const KEPT_TEXT_ID = 'kept-text-cards';

/**
 * Where the author was before they came to the kept text's cards from the status bar: focus goes back there, past the
 * button, which goes with the last of the cards. Apart from `noticesCameFrom`, which a dialog over the cards moves on.
 */
let keptTextCameFrom: HTMLElement | null = null;

/** Focus has come to the status bar's kept text button, or a press is about to show its cards. */
export function noteBeforeKeptText(from: Element | null): void {
  // Back on the button from its own cards: where the author was before them stands.
  if (from?.closest(`#${KEPT_TEXT_ID}`)) return;
  // By way of another notice: where they were before that one.
  const at = from?.closest('.toasts') ? noticesCameFrom : from;
  if (at?.closest('.status-bar .kept-text')) return;
  keptTextCameFrom = at instanceof HTMLElement && at !== document.body ? at : null;
}

/** Where that was, while focus can still go back there and the cards are the status bar's to show. */
const beforeKeptText = () =>
  useStore.getState().keptTextView !== 'cards' && keptTextCameFrom?.isConnected && reachable(keptTextCameFrom) ? keptTextCameFrom : null;

/** Show the kept text's cards and go to the first one's Copy text. */
export function showKeptText(): void {
  flushSync(() => useStore.setState({ keptTextView: 'open' }));
  document.querySelector<HTMLElement>(`#${KEPT_TEXT_ID} button`)?.focus();
}

/**
 * Put the kept text's cards away, back to the status bar's count; nothing of them is discarded. Focus in them goes back
 * first to where the author was (the line they were writing), else to the button that shows them again. Only cards the
 * status bar shows: once it has gone, they are the notices' own, with nothing else to find them by.
 */
export function putKeptTextAway(): void {
  if (useStore.getState().keptTextView !== 'open') return;
  // The stack's "more above" bar goes with them too, once the rest fits.
  if (document.activeElement?.closest(`#${KEPT_TEXT_ID}, .notices-above`))
    (beforeKeptText() ?? document.querySelector<HTMLElement>('.status-bar .kept-text'))?.focus({ preventScroll: true });
  useStore.setState({ keptTextView: 'away' });
}

/**
 * Escape puts the cards the status bar shows away, from them, its button or a notice beside them: that press never also
 * leaves Focus writing or the view behind them. A dialog over them has the key first.
 */
export function escapeKeptText(e: React.KeyboardEvent): void {
  if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return;
  if (useStore.getState().keptTextView !== 'open' || openDialogs.length) return;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat) putKeptTextAway();
}

/**
 * A decision with focus in it is going (answered, or gone by itself): focus goes on to the next decision's expected
 * answer (or its first), or back where it was before it came into the notices, never dropping onto the page. Never to
 * a status notice: the key that answered must not then press its Undo or Dismiss.
 */
export function handOffNoticeFocus(going: HTMLElement, back: HTMLElement | null = noticesCameFrom) {
  const next = [...document.querySelectorAll<HTMLElement>('.toasts .toast:is(.held, .rename-offer, .live-request, .host-theme)')]
    .filter((t) => t !== going)
    .map((t) => t.querySelector<HTMLElement>('.btn-primary:not(:disabled)') ?? t.querySelector<HTMLElement>('button:not(:disabled)'))
    .find((b): b is HTMLElement => !!b && reachable(b));
  if (next) return next.focus();
  if (back?.isConnected && reachable(back) && !going.contains(back)) return back.focus();
  // Where it came from has gone (the editor it was typed in closed): the screen's first control, never the page itself.
  const root = document.getElementById('root');
  if (root && !root.inert)
    tabStops(root)
      .find((n) => !going.contains(n))
      ?.focus();
}

/** The control Enter went down on, for one that acts as Enter is let go (see enterOnKeyUp). */
let enterDownOn: EventTarget | null = null;
/**
 * Enter acts as it is let go, as a notice's Dismiss does: what the press does moves focus, and a held key's repeats
 * would then press whatever took it (the next notice's answer, or a control on the screen behind).
 */
export const enterOnKeyUp = {
  onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat) enterDownOn = e.currentTarget;
  },
  onKeyUp: (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'Enter' || enterDownOn !== e.currentTarget) return;
    enterDownOn = null;
    e.currentTarget.click();
  }
};

/**
 * A consequential button (an answer to a question, Publish, Cancel publish) acts on a fresh press only. Enter or Space
 * held down on the control before it, whose press moved focus here, repeats onto this one, and would answer a question
 * nobody read or start or stop work nobody chose. The first press still acts as it goes down, unlike enterOnKeyUp.
 * On a form it also stops a held Enter submitting from a field that focus was handed to (a suggested address after
 * connecting), while held Space still types and Enter in a multi-line field still breaks lines.
 */
export const ignoreHeldKey = {
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
    if (!e.repeat) return;
    const t = e.target as HTMLElement;
    const typing = t instanceof HTMLTextAreaElement || t.isContentEditable;
    if (e.key === 'Enter' && !typing) e.preventDefault();
    else if (e.key === ' ' && !typing && !(t instanceof HTMLInputElement)) e.preventDefault();
  }
};

/** A decision row going with focus in it (answered, discarded) hands focus to the next kept edit's first answer, then to
 *  any other notice with an answer, then back where it came from (`cameFrom` when it says): never onto the page. */
export function useHandOffWhenGone(row: RefObject<HTMLElement | null>, cameFrom?: () => HTMLElement | null) {
  useLayoutEffect(
    () => () => {
      const el = row.current;
      if (!el?.contains(document.activeElement)) return;
      const next = [...document.querySelectorAll<HTMLElement>('.toast.held')].find((r) => r !== el);
      if (next) (next.querySelector<HTMLElement>('button') ?? next).focus();
      else handOffNoticeFocus(el, cameFrom?.() ?? undefined);
    },
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );
}

/**
 * Copy text that says whether it worked, for three seconds, so nobody discards wording they believe they kept.
 * `holdFailure` keeps a refusal said until the next copy: what to do instead stays in view as long as it is needed.
 */
export function useCopyText({ holdFailure = false }: { holdFailure?: boolean } = {}): ['yes' | 'no' | null, (text: string) => void] {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  useEffect(() => {
    if (!copied || (holdFailure && copied === 'no')) return;
    const timer = setTimeout(() => setCopied(null), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = (text: string) => {
    setCopied(null);
    void (navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('No clipboard'))).then(
      () => setCopied('yes'),
      () => setCopied('no')
    );
  };
  return [copied, copy];
}

/** What Copy text did, said to screen readers too: a button's new label alone is not announced. */
export function CopiedStatus({ copied }: { copied: 'yes' | 'no' | null }) {
  return (
    <span className="sr-only" role="status">
      {copied === 'yes' ? 'Copied.' : copied === 'no' ? 'Could not copy. Select the text and copy it instead.' : ''}
    </span>
  );
}

/**
 * A notice offering words that were not saved, to copy: its message, then Copy text. The notice stays, since it holds
 * the only copy of them, and the button says whether copying worked; once it has not, the words show in the notice, to
 * select and copy by hand. Dismiss is how it goes.
 */
function CopyOffer({ t, text }: { t: ToastItem; text: string }) {
  const [copied, copy] = useCopyText();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (copied === 'no') setShown(true);
  }, [copied]);
  return (
    <>
      <span className="grow toast-body">
        <span className="toast-text" id={`toast-text-${t.id}`}>
          {t.text}
        </span>
        {shown && <q className="toast-quote">{text}</q>}
        <span className="notice-later">Copy text once this dialog is closed.</span>
      </span>
      <button className="btn btn-sm btn-ghost" onClick={() => copy(text)}>
        {copied ? (copied === 'yes' ? 'Copied' : 'Could not copy') : 'Copy text'}
      </button>
      <CopiedStatus copied={copied} />
    </>
  );
}

/**
 * Text a guest typed that a live session ended before the host had it (#1462), kept on offer to copy: a decision
 * card like a held edit's, saying what it was for and in whose project, why it was not sent, the words themselves,
 * and Copy text, the answer that keeps them. It is kept through whatever is opened next until it is discarded: over the
 * editor it waits in the status bar (UnsentCards).
 */
function UnsentRow({ u }: { u: UnsentCard }) {
  const row = useRef<HTMLDivElement>(null);
  useHandOffWhenGone(row, beforeKeptText);
  const [copied, copy] = useCopyText();
  const whyId = useId();
  return (
    <div
      ref={row}
      className="toast held unsent"
      role="group"
      tabIndex={-1}
      aria-label={`${u.label}, ${u.project}`}
      aria-describedby={whyId}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault();
      }}
    >
      <Pencil />
      <div className="grow held-body">
        <span className="held-where">
          {u.label}, in {u.project}
        </span>
        <span id={whyId}>{notSentReport(u.why, u.uncertain)}</span>
        <q className="held-text">{u.text}</q>
        <span className="notice-later">Copy text once this dialog is closed.</span>
        <span className="held-actions">
          <button className="btn btn-sm btn-primary" onClick={() => copy(u.text)}>
            {copied ? (copied === 'yes' ? 'Copied' : 'Could not copy') : 'Copy text'}
          </button>
          <button className="btn btn-sm btn-ghost" onClick={() => discardUnsent(u.id)} {...enterOnKeyUp}>
            Discard
          </button>
        </span>
        <CopiedStatus copied={copied} />
      </div>
    </div>
  );
}

/**
 * The cards of the text kept from live sessions (#1462). Over the editor (#5831) they show only while the author is at
 * them: working anywhere else puts them away, so they never lie over the line being written, and so does Escape
 * (escapeKeptText).
 */
function UnsentCards({ cards, fromStatusBar }: { cards: UnsentCard[]; fromStatusBar: boolean }) {
  useEffect(() => {
    if (!fromStatusBar) return;
    const left = (at: EventTarget | null) => {
      // A dialog over them is answered first: they are there, as every notice is, when it closes. Nor for a notice beside
      // them: the stack closing up would move the button being pressed.
      // A dialog's own field can take focus before the dialog counts as open.
      if (openDialogs.length || (at instanceof Element && at.closest('.overlay-backdrop, .toasts, .status-bar .kept-text'))) return;
      putKeptTextAway();
    };
    const onTarget = (e: Event) => left(e.target);
    // A press in the website's frame is the frame's own: only the window losing focus to it says so, a moment before
    // focus has moved there. Going to another app, to paste the text there, leaves focus where it was.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onBlur = () => {
      clearTimeout(timer);
      timer = setTimeout(() => document.activeElement instanceof HTMLIFrameElement && left(document.activeElement));
    };
    document.addEventListener('focusin', onTarget, true);
    document.addEventListener('pointerdown', onTarget, true);
    window.addEventListener('blur', onBlur);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('focusin', onTarget, true);
      document.removeEventListener('pointerdown', onTarget, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [fromStatusBar]);
  return (
    <div id={KEPT_TEXT_ID} className="toast-group" role="region" aria-label="Text kept to copy">
      {cards.map((u) => (
        <UnsentRow key={u.id} u={u} />
      ))}
    </div>
  );
}

/** What a kept copy's notice says about where it stands (lib/draft-copies.ts, #3838). */
/**
 * Resolves once what a field just sent has landed and the project has taken it: an edit held back for the author (the AI
 * was working, or its field changed somewhere else meanwhile) waits until that is answered, so its text is still kept
 * for a crash until then.
 */
function takenIn(text: string): Promise<unknown> {
  const ws = useStore.getState().snapshot?.workspaceKey;
  const held = () => useStore.getState().heldEdits.some((h) => h.workspace === ws && h.text === text);
  return appliesLanded().then((): Promise<void> | undefined =>
    held()
      ? new Promise<void>((resolve) => {
          const off = useStore.subscribe(() => {
            if (held()) return;
            off();
            resolve();
          });
        })
      : undefined
  );
}

const COPY_STATE_WORDS: Record<CopyState, string> = {
  waiting: 'Not saved yet. It goes back in place when you open where you typed it.',
  back: 'Back in place, and not saved yet.',
  changed: 'Not saved. Where you typed it has changed since, so it was not put back.'
};
/** How much of a kept copy its notice quotes: Copy text copies all of it. */
const COPY_QUOTE = 2000;

/**
 * Text typed before the editor stopped and read back (#3838): a decision card like a live session's unsent text, saying
 * what it was for and where it stands (waiting for its field, back in it, or its field changed since), the words, and
 * Copy text and Discard. It stays until it is saved where it was typed, or discarded.
 */
function DraftCopyRow({ c }: { c: CopyCard }) {
  const row = useRef<HTMLDivElement>(null);
  useHandOffWhenGone(row);
  const [copied, copy] = useCopyText();
  const whyId = useId();
  return (
    <div
      ref={row}
      className="toast held unsent"
      role="group"
      tabIndex={-1}
      aria-label={c.label}
      aria-describedby={whyId}
      data-copy-state={c.state}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault();
      }}
    >
      <Pencil />
      <div className="grow held-body">
        <span className="held-where">{c.label}</span>
        <span id={whyId}>{COPY_STATE_WORDS[c.state]}</span>
        <q className="held-text">{c.text.length > COPY_QUOTE ? `${c.text.slice(0, COPY_QUOTE)}…` : c.text}</q>
        <span className="notice-later">Copy text once this dialog is closed.</span>
        <span className="held-actions">
          <button className="btn btn-sm btn-primary" onClick={() => copy(c.text)}>
            {copied ? (copied === 'yes' ? 'Copied' : 'Could not copy') : 'Copy text'}
          </button>
          {/* Pressed, it takes no focus: the field it discards from is not left first, which would save that very text. */}
          <button
            className="btn btn-sm btn-ghost"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => settleDraftCopy(c.key)}
            {...enterOnKeyUp}
          >
            Discard
          </button>
        </span>
        <CopiedStatus copied={copied} />
      </div>
    </div>
  );
}

/**
 * Canvas text kept from before the editor stopped (#3839), offered back by CanvasDraftRow: loaded only when there is
 * some, so Welcome, which never has any, never evaluates the editing it checks the text with (#958).
 */
const CanvasDraftRow = lazy(() => import('./CanvasDraftRow').then((m) => ({ default: m.CanvasDraftRow })));

/** The answers that keep the author's edit: the first of them on offer is the row's expected answer. */
const KEEPS_EDIT = new Set<HeldAction>(['save-now', 'stop-apply', 'apply', 'replace', 'retry']);

/** A typed edit that could not be saved as it was made (the AI was working, or its field changed somewhere else
 *  meanwhile): kept, with what can be done with it now. */
function HeldEditRow({ h, aiRunId }: { h: HeldEdit; aiRunId: string | null }) {
  const phase = useStore((s) => (s.runKeeping && s.activeRunId === aiRunId ? 'keeping' : runPhase(editRunStatus(s))));
  const saveable = useStore((s) => s.runSaveable && s.runMode !== 'ask' && s.activeRunId === aiRunId);
  const { message, actions } = heldPrompt(h, !!aiRunId, phase, saveable);
  const row = useRef<HTMLDivElement>(null);
  // The buttons change with the edit's state and the AI's. Focus that was on one stays in the row, and a
  // row that goes (saved or discarded) hands focus to the next one, never dropping it on the page.
  const hadFocus = useRef(false);
  const shown = actions.join();
  useEffect(() => {
    const el = row.current;
    if (!el || !hadFocus.current || el.contains(document.activeElement)) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    (el.querySelector<HTMLElement>('button') ?? el).focus();
  }, [h.phase, h.writing, h.stopping, shown]);
  useHandOffWhenGone(row);
  const [copied, copy] = useCopyText();
  const run = (a: HeldAction) => {
    // Dismissing a save that did not finish only takes the row away: reopening the project still finishes it.
    if (a === 'discard' || a === 'dismiss') discardHeld(h.id);
    // Saved beside the question the AI waits on: nothing is stopped.
    else if (a === 'save-now') void saveHeldNow(h.id);
    else if (a === 'copy') copy(h.text ?? '');
    // Only "Undo the AI’s changes and apply my edit" stops anything, and only the request the row showed.
    else void applyHeld(h.id, { replace: a === 'replace', stopRunId: a === 'stop-apply' ? (aiRunId ?? undefined) : undefined });
  };
  return (
    <div
      ref={row}
      className="toast held"
      role="group"
      tabIndex={-1}
      aria-label={`Edit not saved: ${heldHeading(h.label, h.place)}`}
      onFocus={() => (hadFocus.current = true)}
      onBlur={(e) => {
        // Moving out of the row on purpose; a button removed under focus moves nowhere.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) hadFocus.current = false;
      }}
      // An answer moves focus on (to the next row's buttons): a held Enter's repeats never press what took it.
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault();
      }}
    >
      <Pencil />
      <div className="grow held-body">
        <span className="held-where">{heldHeading(h.label, h.place)}</span>
        {/* Why it waits comes before what was typed. Only what this edit's state says is announced when it changes,
            not the whole row. */}
        <span role="status">{message}</span>
        {h.text !== null && <q className="held-text">{h.text || '(empty)'}</q>}
        <span className="notice-later">Answer once this dialog is closed.</span>
        <span className="held-actions">
          {actions.map((a, i) => (
            <button
              key={a}
              className={`btn btn-sm ${i === 0 && KEEPS_EDIT.has(a) ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => run(a)}
              {...(a === 'discard' ? enterOnKeyUp : {})}
            >
              {a === 'copy' && copied ? (copied === 'yes' ? 'Copied' : 'Could not copy') : HELD_LABELS[a]}
            </button>
          ))}
        </span>
        <CopiedStatus copied={copied} />
      </div>
    </div>
  );
}

type ToastItem = ReturnType<typeof useStore.getState>['toasts'][number];
/** How long an action a dialog held back stays on offer once the last dialog has closed. */
const RETURN_MS = 6000;
/** How long an action stays after the pointer and focus have both left it. */
const LINGER_MS = 2000;
/** The most notices shown at once. */
const MAX_SHOWN = 3;

/**
 * The notices on screen, of `ordered` (oldest first): never more than MAX_SHOWN. Those the author is pointing at
 * or in keep their place, so a new arrival never pulls one from under them, and the newest take the rest.
 */
function shownNotices<T extends { id: number }>(ordered: T[], held: (id: number) => boolean): T[] {
  const engaged = ordered.filter((t) => held(t.id)).slice(-MAX_SHOWN);
  const room = MAX_SHOWN - engaged.length;
  const newest = room > 0 ? ordered.filter((t) => !held(t.id)).slice(-room) : [];
  const shown = new Set([...engaged, ...newest]);
  return ordered.filter((t) => shown.has(t));
}

/**
 * Notices with an action (Undo) outlive their store timer while that action cannot be used yet, so it is never
 * lost. While any dialog is open every action notice is held, and one the store has already retired stays out
 * of sight; once the last dialog closes each gets a full RETURN_MS from that moment. While the pointer is over
 * any notice, or focus is in it, it is held too, and goes LINGER_MS after both have left. The store's timer is
 * left alone: a notice it removes early is kept here, in the same place on the page, until its time is up.
 */
function useActionTimes(toasts: ToastItem[], dialogOpen: boolean, savedRetired: number, historyRetired: number, guestNotesRetired: number) {
  // Every action notice still in play, and any other the author has pointed at or been in, and when each may go
  // (Infinity while held).
  const known = useRef(new Map<number, ToastItem>());
  const until = useRef(new Map<number, number>());
  // A notice's time when the pointer or focus arrived, so leaving it never shortens that time.
  const before = useRef(new Map<number, number>());
  const hovered = useRef(new Set<number>());
  const focused = useRef(new Set<number>());
  // Bumped for each notice a dialog held back, when the last dialog closes: the notice is put back as a new
  // element, so the live region announces it, and its Undo, again.
  const round = useRef(new Map<number, number>());
  // Notices waiting for one of the visible slots: their time starts when they get one.
  const waiting = useRef(new Set<number>());
  // The notice focus was in has gone for good: this picks the one that replaced it (an error said again, a newer
  // History notice), which focus goes on to. With none, it moves as it does when a notice is dismissed.
  const refocus = useRef<((t: ToastItem) => boolean) | null>(null);
  const wasOpen = useRef(dialogOpen);
  const [, setTick] = useState(0);
  const refresh = () => setTick((n) => n + 1);
  const live = (id: number) => toasts.some((t) => t.id === id);
  const engaged = (id: number) => hovered.current.has(id) || focused.current.has(id);
  const inPlay = (id: number) => live(id) || (until.current.get(id) ?? 0) > Date.now();
  const forget = (id: number) => {
    for (const m of [known.current, until.current, before.current, round.current]) m.delete(id);
    for (const m of [hovered.current, focused.current, waiting.current]) m.delete(id);
  };
  // The last dialog just closed: each notice it held is put back as a new element (re-keyed here, while
  // rendering, so it mounts once), and the live region announces it and its Undo again.
  if (wasOpen.current && !dialogOpen)
    for (const [id, t] of until.current) if (t === Infinity && !engaged(id)) round.current.set(id, (round.current.get(id) ?? 0) + 1);
  wasOpen.current = dialogOpen;
  for (const t of toasts) if (t.action) known.current.set(t.id, t);
  // The store takes an error away only for good (dismissed, or said again), and so does a new draft a "saved"
  // notice, and a newer Undo or Redo, or its page being shown, a History notice: however they are held, none is kept.
  for (const t of [...known.current.values()]) {
    const saved = !t.action && t.kind === 'success' && t.id <= savedRetired;
    const history = !!t.history && t.id <= historyRetired;
    const notes = !!t.guestNotes && t.id <= guestNotesRetired;
    if (live(t.id) || !(t.kind === 'error' || saved || history || notes)) continue;
    if (focused.current.has(t.id)) {
      if (t.kind === 'error') refocus.current = (n) => n.kind === 'error' && n.text === t.text;
      else if (history) refocus.current = (n) => !!n.history;
      else if (notes) refocus.current = (n) => !!n.guestNotes;
    }
    forget(t.id);
  }
  // Worked out while rendering, so a held notice never leaves the page between the store dropping it and this
  // taking it over: the same element stays, and so does any focus in it.
  const now = Date.now();
  const kept = [...known.current.values()].filter((t) => !live(t.id) && (until.current.get(t.id) ?? 0) > now);
  useEffect(() => {
    if (dialogOpen) {
      // Nothing behind a dialog is pointed at or focused: a notice the dialog hid gets no leave event.
      hovered.current.clear();
      focused.current.clear();
      for (const [id, t] of known.current) {
        // Only an action waits for the dialog: any other notice has no time left once nothing is holding it.
        if (!t.action) until.current.set(id, 0);
        else if (inPlay(id)) until.current.set(id, Infinity);
      }
    } else {
      // The last dialog closed: everything it held back gets a full window from now.
      const end = Date.now() + RETURN_MS;
      for (const [id, t] of until.current) if (t === Infinity && !engaged(id)) until.current.set(id, end);
    }
    refresh();
  }, [dialogOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (dialogOpen) for (const t of toasts) if (t.action) until.current.set(t.id, Infinity);
  }, [toasts, dialogOpen]);
  // Forget notices whose time is up, and wake when the next kept one is due.
  useEffect(() => {
    const at = Date.now();
    for (const id of [...known.current.keys()]) {
      if (live(id) || (until.current.get(id) ?? 0) > at) continue;
      forget(id);
    }
    const next = Math.min(...[...known.current.keys()].filter((id) => !live(id)).map((id) => until.current.get(id) ?? 0));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(refresh, Math.max(0, next - at));
    return () => clearTimeout(timer);
  });
  return {
    kept,
    refocus,
    key: (t: ToastItem) => `${t.id}.${round.current.get(t.id) ?? 0}`,
    held: engaged,
    /** Of `candidates` (every notice that could show), those not in `visible` wait, and their time starts
     *  only once they get a slot. */
    slots: (candidates: ToastItem[], visible: Set<number>) => {
      let changed = false;
      for (const t of candidates) {
        if (!t.action) continue;
        if (!visible.has(t.id)) {
          waiting.current.add(t.id);
          if (until.current.get(t.id) !== Infinity) (until.current.set(t.id, Infinity), (changed = true));
        } else if (waiting.current.delete(t.id) && !engaged(t.id)) {
          until.current.set(t.id, Date.now() + RETURN_MS);
          changed = true;
        }
      }
      if (changed) refresh();
    },
    engage: (t: ToastItem, how: 'hover' | 'focus', on: boolean) => {
      const set = how === 'hover' ? hovered.current : focused.current;
      if (on) {
        if (set.has(t.id)) return;
        known.current.set(t.id, t);
        if (!engaged(t.id)) {
          const was = until.current.get(t.id) ?? 0;
          before.current.set(t.id, Number.isFinite(was) ? was : 0);
        }
        set.add(t.id);
        until.current.set(t.id, Infinity);
      } else {
        if (!set.delete(t.id) || engaged(t.id)) return;
        // While a dialog is open an action notice stays held; its window starts when the dialog closes.
        if (!openDialogs.length || !t.action) until.current.set(t.id, Math.max(before.current.get(t.id) ?? 0, Date.now() + LINGER_MS));
        refresh();
      }
    },
    /** The notice is finished with (its action ran, or it was dismissed): nothing here brings it back. */
    forget: (t: ToastItem) => {
      forget(t.id);
      refresh();
    }
  };
}

export function Toasts({ children }: { children?: ReactNode }) {
  const toasts = useStore((s) => s.toasts);
  const held = useStore((s) => s.heldEdits);
  const unsent = useStore((s) => s.unsentTexts);
  const copyCards = useDraftCopyCards();
  const canvasDrafts = useStore((s) => s.canvasDrafts);
  // A live session's ending that left text unsent is said once, from a region already there, with how much is kept:
  // the cards carry the rest, and focus stays where it is.
  const lastBatch = unsent.length ? unsent[unsent.length - 1].batch : 0;
  const keptTextView = useStore((s) => s.keptTextView);
  const unsentSaid = useTransitionAnnouncement(`${lastBatch} ${keptTextView}`, (prevKey, nextKey) => {
    const [prev, next] = [prevKey, nextKey].map((k) => ({ batch: parseInt(k, 10), view: k.split(' ')[1] }));
    const things = (n: number) => (n === 1 ? 'Something you typed is' : `${n} things you typed are`);
    const where = next.view === 'cards' ? 'in the notices to copy' : 'to copy, under Kept text in the status bar';
    if (next.batch > prev.batch) {
      const cards = useStore.getState().unsentTexts.filter((u) => u.batch === next.batch);
      return `${cards[0]?.why ?? ''} ${things(cards.length)} kept ${where}.`;
    }
    // The ending's text discarded: the region stops saying it, quietly.
    if (next.batch < prev.batch) return '';
    if (!next.batch || next.view === prev.view) return null;
    // Back among the notices: the status bar it was said to be in has gone.
    if (next.view === 'cards') return '';
    // The editor has opened with text kept from before it: its cards have gone from the notices, and the text has not.
    return prev.view === 'cards' ? `${things(useStore.getState().unsentTexts.length)} kept ${where}.` : null;
  });
  const snapshot = useStore((s) => s.snapshot);
  // A stop applies to the request still running, and never once AI features are off (#3385): that already stopped it.
  const aiRunId = useStore((s) => (s.snapshot?.aiBusy && s.settings?.ai?.enabled !== false ? (s.snapshot.aiRunId ?? null) : null));
  const dialogOpen = useDialogOpen();
  const previewing = useStore((s) => s.mode === 'preview');
  const savedRetired = useStore((s) => s.savedRetired);
  const historyRetired = useStore((s) => s.historyRetired);
  const guestNotesRetired = useStore((s) => s.guestNotesRetired);
  const times = useActionTimes(toasts, dialogOpen, savedRetired, historyRetired, guestNotesRetired);
  // Notices already on screen when a dialog opens yield to it (dimmed, until looked at), so a stale error never floats
  // over the dialog at full strength; one the dialog raises itself arrives after and stays as it is.
  const [stale, setStale] = useState<ReadonlySet<number>>(new Set());
  const wasDialog = useRef(false);
  useEffect(() => {
    if (dialogOpen && !wasDialog.current) setStale(new Set(useStore.getState().toasts.map((t) => t.id)));
    else if (!dialogOpen && wasDialog.current) setStale(new Set());
    wasDialog.current = dialogOpen;
  }, [dialogOpen]);
  // Crowded and scrolled to its foot: how many notices are out of sight above, and whether one is an error.
  const [aboveCount, setAboveCount] = useState(0);
  const [aboveError, setAboveError] = useState(false);
  // Those notices, by id: an action among them waits, as one held back by a dialog does, and its time starts once it
  // is scrolled into view.
  const [aboveIds, setAboveIds] = useState('');
  // A kept notice is shown only once no dialog holds it back, and only while its action still applies; it then
  // returns as a new status message, so its Undo is announced again.
  // An Update live site (#3068) applies only while the store still offers it: it takes one down once it no longer
  // applies, or a newer one takes its place, and one a dialog or the pointer keeps on screen says what is no longer so.
  const liveHolds = (t: ToastItem) => !t.action?.live || toasts.some((n) => n.id === t.id);
  const actionable = (t: ToastItem) => {
    const a = t.action;
    return (
      !!a &&
      (!a.undoes || undoAvailable(a.undoes, snapshot)) &&
      (!a.stops || aiRunId === a.stops) &&
      (!a.opening || snapshot?.workspaceKey === a.opening) &&
      liveHolds(t)
    );
  };
  // A notice the store has retired stays while a dialog's hold or the author's pointer or focus keeps it.
  const kept = times.kept.filter((t) => (!dialogOpen || times.held(t.id)) && (!t.action || actionable(t)));
  // In the order they arrived (a kept notice stays where it was), and at most a few, so the band at the bottom
  // stays small; any others show as those go.
  const ordered = [...toasts, ...kept].sort((a, b) => a.id - b.id);
  const shownToasts = shownNotices(ordered, times.held);
  useEffect(() => {
    const above = new Set(aboveIds.split(' ').filter(Boolean).map(Number));
    if (!dialogOpen) times.slots(ordered, new Set(shownToasts.filter((t) => !above.has(t.id)).map((t) => t.id)));
  });
  useLayoutEffect(() => {
    const replaces = times.refocus.current;
    if (!replaces) return;
    times.refocus.current = null;
    const again = [...shownToasts].reverse().find(replaces);
    if (again) document.getElementById(`toast-text-${again.id}`)?.closest('.toast')?.querySelector<HTMLElement>('.toast-dismiss')?.focus();
    // Left alone when whatever retired it has put focus somewhere already.
    else if (!document.activeElement || document.activeElement === document.body) focusOn(0);
  });
  // The notices' band at the bottom of the window (from their top edge, plus clearance), which dialogs stop short of.
  const stack = useRef<HTMLDivElement>(null);
  const remeasure = useRef<() => void>(() => undefined);
  // Text a session's ending kept arrives at the foot of the stack: a crowded stack scrolled elsewhere shows it, unless
  // focus is in a notice the author is answering.
  useEffect(() => {
    const el = stack.current;
    if (!lastBatch || !el) return;
    const frame = requestAnimationFrame(() => {
      if (el.hasAttribute('data-crowded') && !el.contains(document.activeElement)) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [lastBatch]);
  useLayoutEffect(() => {
    const el = stack.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const measure = () => {
      const box = el.getBoundingClientRect();
      const notices = [...el.querySelectorAll<HTMLElement>('.toast')];
      root.style.setProperty('--toast-band', notices.length && box.height ? `${Math.ceil(innerHeight - box.top + 16)}px` : '0px');
      // The room the notices have: below the toolbar, and while a dialog is open, below the least of it a dialog keeps
      // (its 240px floor, centred between its margins), so a crowded stack never reaches a dialog's controls.
      const bottom = parseFloat(getComputedStyle(el).getPropertyValue('--notices-bottom')) || 40;
      const style = getComputedStyle(root);
      const toolbar = parseFloat(style.getPropertyValue('--toolbar-bottom')) || parseFloat(style.getPropertyValue('--toolbar-h')) || 52;
      let room = innerHeight - bottom - toolbar - 16;
      if (openDialogs.length) room = Math.min(room, Math.max(120, 0.89 * innerHeight - 240 - bottom - 16));
      el.style.setProperty('--notices-room', `${Math.floor(room)}px`);
      // More notices than fit: the stack is bounded and scrolls (primitives.css), so none is lost off the top of the
      // window. Measured against the room it has, not its bounded height. Crowded, the cards are a little shorter (a
      // quote shows one line), so the stack stays crowded until it would fit with room to spare: it never flips back
      // and forth at the edge.
      const was = el.hasAttribute('data-crowded');
      const need = el.scrollHeight - (was ? 16 : 0);
      // What the quotes would take back uncrowded: each shows up to three lines, two in a short window.
      const cap = innerHeight <= 780 ? 40 : 60;
      const regrow = [...el.querySelectorAll<HTMLElement>('.toast.held .held-text')].reduce(
        (sum, q) => sum + Math.max(0, Math.min(q.scrollHeight, cap) - q.clientHeight),
        0
      );
      const crowded = was ? need + regrow + 24 > room : need > room;
      // Newly crowded, it opens at its foot: the decisions waiting for an answer sit there, unless focus is in a
      // notice, which stays in view.
      if (crowded && !el.hasAttribute('data-crowded'))
        requestAnimationFrame(() => {
          const inside = el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
          if (inside) inside.scrollIntoView({ block: 'nearest' });
          else el.scrollTop = el.scrollHeight;
        });
      el.toggleAttribute('data-crowded', crowded);
      // What is wholly out of sight above, said at the top of the stack by a bar that lies over it and takes no room of
      // its own (showing it moves nothing). Only once the stack is scrolled further than the bar is tall: scrolled
      // less, the first notice is clipped like any scrolled content, and its action is still there to press.
      const barred = crowded && el.scrollTop > 40;
      const top = el.getBoundingClientRect().top + (barred ? 36 : 0);
      const hidden = barred ? notices.filter((n) => n.getBoundingClientRect().bottom <= top) : [];
      setAboveCount(hidden.length);
      setAboveError(hidden.some((n) => n.classList.contains('error')));
      // An action waits while its own button is out of sight (behind the bar or above the stack), whatever shows of
      // the message around it.
      const covered = crowded
        ? notices.filter((n) => (n.querySelector('.btn')?.getBoundingClientRect().bottom ?? Infinity) <= top + 2)
        : [];
      setAboveIds(covered.map((n) => n.dataset.notice ?? '').join(' '));
    };
    remeasure.current = measure;
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    // Watch what is inside too: the stack's own box stops growing once it is bounded.
    const inside = new MutationObserver(measure);
    inside.observe(el, { childList: true, subtree: true });
    // And the canvas's foot, which the stack stands above (lib/canvas-foot.ts): a bar arriving or wrapping moves it.
    const foot = new MutationObserver(measure);
    foot.observe(document.body, { attributes: true, attributeFilter: ['style'] });
    addEventListener('resize', measure);
    addEventListener(TOOLBAR_MOVED, measure);
    el.addEventListener('scroll', measure, { passive: true });
    return () => {
      watch.disconnect();
      inside.disconnect();
      foot.disconnect();
      removeEventListener('resize', measure);
      removeEventListener(TOOLBAR_MOVED, measure);
      el.removeEventListener('scroll', measure);
      root.style.removeProperty('--toast-band');
    };
  }, []);
  // A dialog opening or closing, and the Preview pill coming or going, change the room the stack has without
  // changing the stack: measured again once they have drawn.
  useEffect(() => {
    const frame = requestAnimationFrame(() => remeasure.current());
    return () => cancelAnimationFrame(frame);
  }, [dialogOpen, previewing]);
  // Where focus was before it came into the notices, to go back there once none is left to take it.
  const cameFrom = useRef<HTMLElement | null>(null);
  // The dismiss button Enter went down on.
  const pressed = useRef<EventTarget | null>(null);
  // Whether the key last pressed on a notice's action was Enter.
  const entered = useRef(false);
  const dismiss = (t: ToastItem, button: HTMLButtonElement) => {
    const buttons = () => [...stack.current!.querySelectorAll<HTMLButtonElement>('.toast-dismiss')];
    const at = buttons().indexOf(button);
    // Focus in the row goes with it. A press with the pointer leaves focus where it was, so elsewhere it stays.
    const focused = !!button.closest('.toast')?.contains(document.activeElement);
    flushSync(() => {
      times.forget(t);
      dismissToast(t.id);
    });
    if (focused) focusOn(at);
  };
  // Focus whose notice has gone: to the notice now at `at`, else back to where it was before it came here.
  const focusOn = (at: number) => {
    const left = [...stack.current!.querySelectorAll<HTMLButtonElement>('.toast-dismiss')];
    const next = left[Math.min(at, left.length - 1)];
    if (next) return next.focus();
    const dialog = openDialogs[openDialogs.length - 1];
    const back = cameFrom.current;
    if (back?.isConnected && reachable(back) && (!dialog || dialog.contains(back))) back.focus();
    else if (dialog) (tabStops(dialog)[0] ?? dialog).focus();
  };
  const renderToast = (t: ToastItem) => (
    <div
      key={times.key(t)}
      className={`toast ${t.kind}`}
      data-notice={t.id}
      data-stale={stale.has(t.id) && dialogOpen ? '' : undefined}
      onMouseEnter={() => times.engage(t, 'hover', true)}
      onMouseLeave={() => times.engage(t, 'hover', false)}
      onFocus={() => times.engage(t, 'focus', true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && times.engage(t, 'focus', false)}
    >
      {t.kind === 'error' ? <CircleAlert /> : t.kind === 'success' ? <CircleCheck /> : <Info />}
      {/* An error sits in the alert region, not the status one. */}
      {actionable(t) && t.action!.copies ? (
        <CopyOffer t={t} text={t.action!.copies.text} />
      ) : (
        <span className="grow toast-body">
          <span className="toast-text" id={`toast-text-${t.id}`}>
            {t.text}
          </span>
          {actionable(t) && <span className="notice-later">{t.action!.label} once this dialog is closed.</span>}
        </span>
      )}
      {/* An Undo whose change has been undone some other way, or whose project has closed, is withdrawn. */}
      {actionable(t) && !t.action!.copies && (
        <button
          className="btn btn-sm btn-ghost"
          onKeyDown={(e) => (entered.current = e.key === 'Enter')}
          onClick={(e) => {
            const at = [...stack.current!.querySelectorAll('.toast')].indexOf(e.currentTarget.closest('.toast')!);
            const keyed = e.detail === 0 && document.activeElement === e.currentTarget;
            const held = entered.current;
            entered.current = false;
            flushSync(() => {
              times.forget(t);
              t.action!.run();
              dismissToast(t.id);
            });
            if (!keyed) return;
            // From the keyboard, focus goes on as it does from Dismiss, unless the action put it somewhere (a dialog, say):
            // on the page, the next Delete would remove what is selected there. Enter presses as it goes down, so focus
            // waits until it is let go: its repeats would press what took focus.
            const handOff = () => {
              if (!document.activeElement || document.activeElement === document.body) focusOn(at);
            };
            if (!held) return handOff();
            const letGo = (up: KeyboardEvent) => {
              if (up.key !== 'Enter') return;
              removeEventListener('keyup', letGo, true);
              handOff();
            };
            addEventListener('keyup', letGo, true);
          }}
        >
          {t.action!.label}
        </button>
      )}
      <Tooltip label="Dismiss">
        <button
          type="button"
          className="toast-dismiss"
          aria-label="Dismiss notice"
          aria-describedby={`toast-text-${t.id}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => dismiss(t, e.currentTarget)}
          // Enter dismisses as it is let go, as Space does: dismissing moves focus, and a held key's repeats
          // would then press whatever took it, which in a dialog can be the button that deletes.
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (!e.repeat) pressed.current = e.currentTarget;
          }}
          onKeyUp={(e) => {
            if (e.key !== 'Enter' || pressed.current !== e.currentTarget) return;
            pressed.current = null;
            e.currentTarget.click();
          }}
        >
          <X />
        </button>
      </Tooltip>
    </div>
  );
  // Rendered outside the app root, so toasts stay readable (and actionable) while a dialog makes the root inert.
  return createPortal(
    <div
      className="toasts"
      ref={stack}
      onFocus={(e) => {
        const from = e.relatedTarget as HTMLElement | null;
        if (from && !e.currentTarget.contains(from)) cameFrom.current = noticesCameFrom = from;
      }}
      onKeyDown={escapeKeptText}
    >
      {aboveCount > 0 && (
        <button
          type="button"
          className="notices-above"
          // A press with the pointer leaves focus where it was (in the field being typed in, say): the bar goes once
          // nothing is above, and would take focus with it.
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            const el = stack.current;
            if (!el) return;
            // From the keyboard, focus goes to the first notice as it comes into view.
            if (e.detail === 0) el.querySelector<HTMLElement>('.toast button:not(:disabled)')?.focus({ preventScroll: true });
            // Reduced motion turns every animation off (reset.css), but a scroll asked of script isn't one CSS reaches.
            el.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
          }}
          // Enter acts as it is let go, as Dismiss's does: focus moves on to the first notice, whose Undo a held
          // key's repeats would otherwise press.
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (!e.repeat) pressed.current = e.currentTarget;
          }}
          onKeyUp={(e) => {
            if (e.key !== 'Enter' || pressed.current !== e.currentTarget) return;
            pressed.current = null;
            e.currentTarget.click();
          }}
        >
          {aboveError ? <CircleAlert /> : <ChevronUp />}
          {aboveError ? `${aboveCount} more above, with an error` : `${aboveCount} more above`}
        </button>
      )}
      {/* Status notices come and go above the decisions, which stay against the bottom edge until they are answered:
          a notice arriving or going never moves a button the author is reaching for. Not atomic: only what arrives is
          read out, never again every notice that is still waiting to be dismissed. */}
      <div className="toast-group" role="status" aria-live="polite" aria-atomic="false">
        {shownToasts.filter((t) => t.kind !== 'error').map(renderToast)}
      </div>
      {/* Errors are said at once, from a region of their own: an assertive alert never nests inside the polite status. */}
      <div className="toast-group" role="alert" aria-live="assertive" aria-atomic="false">
        {shownToasts.filter((t) => t.kind === 'error').map(renderToast)}
      </div>
      {children}
      <JoinRequests />
      <HostThemeOffers />
      {held.length > 0 && (
        <div className="toast-group" role="region" aria-label="Edits not saved yet">
          {held.map((h) => (
            <HeldEditRow key={h.id} h={h} aiRunId={aiRunId} />
          ))}
        </div>
      )}
      {unsent.length > 0 && keptTextView !== 'away' && <UnsentCards cards={unsent} fromStatusBar={keptTextView === 'open'} />}
      {/* Text kept from before the editor stopped: an Inspector field's or a code editor's (#3838), and the canvas's (#3839). */}
      {(copyCards.length > 0 || canvasDrafts.length > 0) && (
        <div className="toast-group" role="region" aria-label="Text kept that is not saved yet">
          {canvasDrafts.length > 0 && (
            <Suspense fallback={null}>
              {canvasDrafts.map((o) => (
                <CanvasDraftRow key={`canvas:${o.id}`} o={o} />
              ))}
            </Suspense>
          )}
          {copyCards.map((c) => (
            <DraftCopyRow key={c.key} c={c} />
          ))}
        </div>
      )}
      <span className="sr-only" role="status">
        {unsentSaid}
      </span>
    </div>,
    document.body
  );
}

/** A loading ring. Inside a labelled control pass `decorative`, so it does not add "Loading" to the control's name. */
export function Spinner({ large, decorative }: { large?: boolean; decorative?: boolean }) {
  return decorative ? (
    <span className={`spinner${large ? ' lg' : ''}`} aria-hidden="true" />
  ) : (
    <span className={`spinner${large ? ' lg' : ''}`} role="progressbar" aria-label="Loading" />
  );
}

/**
 * Keyboard model for a list or tree of rows (WAI-ARIA APG listbox / tree view): the container is one tab
 * stop (the selected row, else the first), Up/Down/Home/End move focus and, by default, selection follows
 * it. With `follow: false` the keys only move focus and the row's own Enter or Space activates it, for rows
 * whose activation is costly (a page row opens that page in the preview). Rows are found by role; each
 * row's own handler does Left/Right for expand and collapse.
 */
export function rovingKeys(e: React.KeyboardEvent<HTMLElement>, role: 'option' | 'treeitem', { follow = true }: { follow?: boolean } = {}) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  // Modified arrows belong to commands (⇧⌘↑/↓ moves the selection); only plain keys navigate.
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  const t = e.target as HTMLElement;
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(`[role="${role}"]`)];
  const i = rows.indexOf((document.activeElement as HTMLElement)?.closest(`[role="${role}"]`) as HTMLElement);
  const n =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? rows.length - 1
        : e.key === 'ArrowDown'
          ? Math.min(rows.length - 1, i + 1)
          : Math.max(0, i - 1);
  const next = rows[n];
  if (!next || n === i) return;
  e.preventDefault();
  next.focus();
  if (follow) next.click();
}

/** After render, make sure exactly one row in the container is tabbable. */
export function useRovingTabStop(ref: React.RefObject<HTMLElement | null>, role: 'option' | 'treeitem') {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rows = [...el.querySelectorAll<HTMLElement>(`[role="${role}"]`)];
    if (!rows.length) return;
    // The focused row keeps the tab stop while focus is in the list (focus moved alone, Cmd/Ctrl+arrows); otherwise,
    // of several selected rows, the one marked as the selection itself (data-primary), then any selected.
    const keep =
      rows.find((r) => r.contains(document.activeElement)) ??
      rows.find((r) => r.dataset.primary === 'true') ??
      rows.find((r) => r.getAttribute('aria-selected') === 'true') ??
      rows[0];
    for (const r of rows) r.tabIndex = r === keep ? 0 : -1;
  });
}

/**
 * Keyboard model for a grid of tiles (WAI-ARIA APG grid): each `[role="grid"]` is one tab stop, the arrow
 * keys move between its cells by their on-screen position (so it follows a CSS grid at any column count),
 * Home/End go to the row's ends and Ctrl+Home/End to the grid's. Focus only: activating a cell stays with
 * Enter or Space, because moving through a palette must never insert anything. Each cell holds one
 * focusable control, found with `[role="gridcell"] > *`.
 */
export function gridKeys(e: React.KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  if (e.metaKey || e.altKey || e.shiftKey || (e.ctrlKey && e.key !== 'Home' && e.key !== 'End')) return;
  const grid = (e.target as HTMLElement).closest<HTMLElement>('[role="grid"]');
  if (!grid) return;
  const cells = [...grid.querySelectorAll<HTMLElement>('[role="gridcell"] > *')];
  const i = cells.indexOf((document.activeElement as HTMLElement | null)?.closest('[role="gridcell"] > *') as HTMLElement);
  if (i < 0) return;
  const boxes = cells.map((c) => c.getBoundingClientRect());
  const cur = boxes[i];
  const sameRow = (b: DOMRect) => Math.abs(b.top - cur.top) < cur.height / 2;
  let n = i;
  // Left and Right go the way the cells are drawn: Left goes on as the grid reads right to left (#4564).
  const step = rowStep(e.key, grid);
  if (step) n = Math.max(0, Math.min(cells.length - 1, i + step));
  else if (e.key === 'Home') n = e.ctrlKey ? 0 : boxes.findIndex(sameRow);
  else if (e.key === 'End') n = e.ctrlKey ? cells.length - 1 : boxes.length - 1 - [...boxes].reverse().findIndex(sameRow);
  else {
    const down = e.key === 'ArrowDown';
    // The cell directly above or below, in the same column; at the grid's edge (or a short last row) focus stays.
    const cx = cur.left + cur.width / 2;
    const below = boxes
      .map((b, k) => ({ b, k }))
      .filter(({ b }) => (down ? b.top >= cur.bottom - 1 : b.bottom <= cur.top + 1) && b.left <= cx && b.right >= cx)
      .sort((a, b) => (down ? a.b.top - b.b.top : b.b.top - a.b.top));
    if (below.length) n = below[0].k;
  }
  e.preventDefault();
  if (n === i || !cells[n]) return;
  for (const c of cells) {
    c.tabIndex = c === cells[n] ? 0 : -1;
    if (c === cells[n]) c.dataset.rove = '1';
    else delete c.dataset.rove;
  }
  cells[n].focus();
}

/** After render, make each grid inside the container exactly one tab stop (the cell last focused, else the first). */
export function useGridTabStops(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    for (const grid of el.querySelectorAll<HTMLElement>('[role="grid"]')) {
      const cells = [...grid.querySelectorAll<HTMLElement>('[role="gridcell"] > *')];
      const keep = cells.find((c) => c.dataset.rove === '1') ?? cells[0];
      for (const c of cells) c.tabIndex = c === keep ? 0 : -1;
    }
  });
}

/** Run fn once the menu or dialog that launched it has closed (a command that opens its own flow, such as
 *  New project, must not be refused by the guard that blocks shortcuts while an overlay is open). */
export function afterOverlaysClose(fn: () => void) {
  let frames = 0;
  const go = () => ((openDialogs.length || openMenus.count) && frames++ < 30 ? requestAnimationFrame(go) : fn());
  requestAnimationFrame(go);
}

/** A File command for the screen shown (`builder-command`): its name, or Open Recent with the project it opens (#4146). */
export type BuilderCommand = string | { cmd: 'open-recent'; dir: string };

/** The project an Open Recent command opens, or null for any other command. */
export const openRecentDir = (detail: unknown): string | null =>
  !!detail &&
  typeof detail === 'object' &&
  (detail as { cmd?: unknown }).cmd === 'open-recent' &&
  typeof (detail as { dir?: unknown }).dir === 'string'
    ? (detail as { dir: string }).dir
    : null;

export const sendCommand = (detail: BuilderCommand) =>
  afterOverlaysClose(() => window.dispatchEvent(new CustomEvent('builder-command', { detail })));

/**
 * A workspace's Close (Content, the SEO view, Site settings), at the top end of its bar: one button and one tooltip
 * for all three, so they read as one way out. The tooltip names what it closes, shows Escape as a keycap while Escape
 * does the same (`escape`: not while Escape steps back inside the workspace first, from an SEO document or an open
 * entry), and says where it goes back to (`destination`) as its muted line. `wordsClassName` lets a bar hide the word
 * while it is narrow, leaving the glyph and the name.
 */
export function WorkspaceClose({
  name,
  destination,
  escape,
  className,
  wordsClassName,
  onClose
}: {
  name: string;
  destination: string;
  escape: boolean;
  className: string;
  wordsClassName?: string;
  onClose: () => void;
}) {
  return (
    <Tooltip label={`Close ${name}`} keys={escape ? '⎋' : undefined} state={destination}>
      <button type="button" className={`btn btn-sm ${className}`} aria-label={`Close ${name}`} onClick={onClose}>
        <X aria-hidden="true" />
        <span className={wordsClassName}>Close</span>
      </button>
    </Tooltip>
  );
}
