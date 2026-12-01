import * as Tip from '@radix-ui/react-tooltip';
import { DEFAULT_SHORTCUTS } from '@shared/shortcuts';
import { cloneElement, createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode, type Ref, type SyntheticEvent } from 'react';
import { controlShortcut, type ShortcutId } from '../lib/shortcut-reference';
import { api, useStore } from '../store';

/** How long the pointer rests on a control before its tooltip shows. */
export const TOOLTIP_DELAY = 375;
/** For this long after a tooltip closes, the next control's shows at once: moving along a row of controls reads each. */
export const TOOLTIP_HANDOFF = 300;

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

/** The tooltip on screen, if any. */
let shown: { close: () => void } | null = null;

/** Closes the tooltip on screen, saying whether there was one: Escape is then the tooltip's alone. */
export function dismissTooltip(): boolean {
  if (!shown) return false;
  shown.close();
  return true;
}

// Escape closes the tooltip and does nothing else (WCAG 1.4.13): not the selection, a workspace or a dialog behind it.
// Listened for from when the module loads, ahead of every listener the editor adds as it mounts.
if (typeof window !== 'undefined') {
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || e.repeat || !dismissTooltip()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true
  );
}

/** Set while the app, not the person, puts focus back on a control (a menu returning to its button). */
let quiet = false;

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

/** What the tooltip reads and passes on from the control it wraps. */
type ControlProps = {
  disabled?: boolean;
  'aria-disabled'?: boolean | 'true' | 'false';
  'aria-describedby'?: string;
  'aria-keyshortcuts'?: string;
  'aria-description'?: string;
  onClick?: (e: SyntheticEvent) => void;
  ref?: Ref<HTMLElement>;
};

/**
 * The app's tooltip (#2961), on Radix Tooltip: the control's name, its shortcut as keycaps written the platform's way
 * (from the row Settings' Keyboard shortcuts lists, by `shortcut`), and a muted line of `state`, such as why the
 * control is unavailable. It wraps one control and adds no element around it.
 *
 * - It shows after TOOLTIP_DELAY of hover, and at once moving from one control to the next; on keyboard focus
 *   (focus-visible), never on a click or a touch.
 * - Pressing the control, scrolling it, its own menu taking focus, and Escape close it. Escape does nothing else.
 * - The pointer can move onto it, and it stays until the pointer and focus leave (WCAG 1.4.13).
 * - A `disabled` control is kept focusable with `aria-disabled` instead, and does nothing when pressed, so its tooltip
 *   and the reason can still be reached.
 * - A screen reader hears the control's own name, once: the bubble is hidden from it, the shortcut is the control's
 *   `aria-keyshortcuts` and the state its description. `label` is for a control with no visible words of its own
 *   (an icon); one with a visible label passes only `shortcut` or `state`.
 */
export function Tooltip({
  label,
  shortcut,
  state,
  side = 'bottom',
  offset = 6,
  children
}: {
  label?: string;
  shortcut?: ShortcutId;
  state?: string;
  side?: Side;
  /** From the control's edge: past a band the control sits in (the rail). */ offset?: number;
  children: ReactElement<ControlProps>;
}) {
  return (
    <TooltipProvider>
      <Shown label={label} shortcut={shortcut} state={state} side={side} offset={offset}>
        {children}
      </Shown>
    </TooltipProvider>
  );
}

function Shown({ label, shortcut, state, side, offset, children }: { label?: string; shortcut?: ShortcutId; state?: string; side: Side; offset: number; children: ReactElement<ControlProps> }) {
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const trigger = useRef<HTMLElement | null>(null);
  /** Pressed since the pointer came: nothing shows until it leaves. */
  const pressed = useRef(false);
  const askAi = useStore((s) => s.settings?.shortcuts?.askAi ?? DEFAULT_SHORTCUTS.askAi);
  const keys = shortcut ? controlShortcut(shortcut, api.platform, askAi) : undefined;
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const me = { close };
    shown = me;
    return () => {
      if (shown === me) shown = null;
    };
  }, [open, close]);

  /** Set while the keyboard's focus is opening it: a press earlier keeps away only the pointer's tooltip. */
  const focusing = useRef(false);
  const change = (next: boolean) => {
    const byFocus = focusing.current;
    focusing.current = false;
    // Not over a press, nor while the control's own menu or popover is open.
    if (next && ((pressed.current && !byFocus) || trigger.current?.getAttribute('aria-expanded') === 'true')) return;
    setOpen(next);
  };

  const own = children.props;
  const disabled = !!own.disabled;
  const control = cloneElement(children, {
    disabled: undefined,
    ...(disabled && {
      'aria-disabled': true,
      // Unavailable: a press (or Enter, or Space) does nothing, and submits no form.
      onClick: (e: SyntheticEvent) => e.preventDefault()
    }),
    ...(keys?.aria && { 'aria-keyshortcuts': keys.aria }),
    ...(state && { 'aria-description': state })
  });

  return (
    <Tip.Root open={open} onOpenChange={change}>
      <Tip.Trigger
        asChild
        ref={trigger}
        // Focus shows the tooltip only when it is the keyboard's (Radix's own open is skipped when this prevents it).
        onFocus={(e) => {
          if (quiet || !e.currentTarget.matches(':focus-visible')) e.preventDefault();
          else focusing.current = true;
        }}
        onBlur={() => (focusing.current = false)}
        onPointerDown={() => (pressed.current = true)}
        onPointerLeave={() => (pressed.current = false)}
        // Radix waits for a pointer move inside the control, and ignores the one that crosses straight from the
        // control whose tooltip showed (it is still deciding whether the pointer is on its way to that tooltip). When
        // that was the only one, the next frame asks again, so the handoff never waits for the pointer to stir.
        onPointerEnter={(e) => {
          if (e.pointerType === 'touch') return;
          const el = e.currentTarget;
          const { clientX, clientY, pointerId, pointerType } = e;
          // The first frame's move lets the last tooltip settle that the pointer has gone; the next opens this one.
          let frames = 3;
          const nudge = () => {
            if (openRef.current || pressed.current || !el.isConnected || !el.matches(':hover')) return;
            el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX, clientY, pointerId, pointerType }));
            if (--frames) requestAnimationFrame(nudge);
          };
          requestAnimationFrame(nudge);
        }}
      >
        <Control control={control} />
      </Tip.Trigger>
      <Tip.Portal>
        <Tip.Content className="tip" side={side} sideOffset={offset} collisionPadding={8} aria-hidden>
          {(label || keys) && (
            <span className="tip-main">
              {label && <span className="tip-name">{label}</span>}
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
          {state && <span className="tip-state">{state}</span>}
        </Tip.Content>
      </Tip.Portal>
    </Tip.Root>
  );
}

/**
 * Radix's trigger props on the control itself. Radix also describes the control by the open tooltip, which would read
 * its name a second time, so that is dropped here: the control keeps its own description (`state`) and nothing more.
 */
function Control({
  control,
  ref,
  'aria-describedby': _radix,
  'data-state': _state,
  ...radix
}: {
  control: ReactElement<ControlProps>;
  ref?: Ref<HTMLElement>;
  'aria-describedby'?: string;
  'data-state'?: string;
} & Record<string, unknown>) {
  const own = control.props as Record<string, unknown>;
  const props: Record<string, unknown> = { ...radix };
  for (const [name, value] of Object.entries(own)) {
    const theirs = radix[name];
    // The control's own handler first, then Radix's, as Radix's Slot composes them; anything else is the control's.
    props[name] = /^on[A-Z]/.test(name) && typeof value === 'function' && typeof theirs === 'function' ? (...args: unknown[]) => (value(...args), theirs(...args)) : value;
  }
  props['aria-describedby'] = own['aria-describedby'];
  props.ref = (node: HTMLElement | null) => {
    for (const r of [ref, own.ref as Ref<HTMLElement> | undefined]) {
      if (typeof r === 'function') r(node);
      else if (r) r.current = node;
    }
  };
  return cloneElement(control, props);
}
