import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Minimize2 } from 'lucide-react';
import {
  autoCompactAt,
  formatTokens,
  usageLevel,
  usagePercent,
  type AutoCompactSetting,
  type AutoCompactThreshold,
  AUTO_COMPACT_THRESHOLDS
} from '@shared/context-usage';
import { Tooltip } from '../../components/Tooltip';
import { openMenus, Segmented } from '../../components/ui';
import { isImeComposing } from '../../lib/ime';

/**
 * How full the conversation's context window is (#4543): a small ring at the foot of the composer, neutral below 70%,
 * amber to 90% and red from there, whose tooltip says the share. Pressed, it opens a popover with the count in tokens,
 * Compact conversation, and the share of the window at which a message compacts the conversation first.
 */

const EDGE = 8;
const GAP = 6;
/**
 * The ring's radius and strokes, in its 16-unit box. The whole ring is the button's identifying graphic, so its track
 * holds the 3:1 control edge even at low usage, hovered too; the used share is set apart by a heavier stroke as well as
 * its ink.
 */
const R = 6;
const TRACK = 1.5;
const STROKE = 2.5;
const CIRCUMFERENCE = 2 * Math.PI * R;

export interface ContextMeterProps {
  /** About the tokens the next request would take, and the window it goes into. */
  used: number;
  total: number;
  /** The window's size is assumed, not known. */
  assumed: boolean;
  /** The model the next message goes to, as the composer names it. */
  model: string;
  /** Why Compact conversation can't be used now, or null when it can. */
  compactBlocked: string | null;
  compacting: boolean;
  onCompact: () => void;
  /** As Settings has it: a window this conversation's size shows the share it compacts at while nothing is chosen. */
  autoCompact: AutoCompactSetting;
  onDevice?: boolean;
  onAutoCompact: (v: AutoCompactThreshold | 'off') => void;
  /** Changes when the conversation does: the popover is put away. */
  conversationId: string | undefined;
}

export function ContextMeter(props: ContextMeterProps) {
  const { used, total, conversationId } = props;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const ratio = total > 0 ? used / total : 0;
  const pct = usagePercent(ratio);
  // The colour follows the share as it is shown, so 70% is never neutral nor 90% amber.
  const level = usageLevel(pct / 100);
  // Another conversation's count is not this one's: the popover goes with the conversation it was opened in.
  useEffect(() => setOpen(false), [conversationId]);
  const fill = Math.min(1, Math.max(0, ratio));
  return (
    <>
      <Tooltip label={`${pct}% of the context window used`} state={props.assumed ? 'Estimated, for an assumed window size' : 'Estimated'}>
        <button
          ref={trigger}
          type="button"
          className={`icon-btn sm context-meter ${level}`}
          aria-label={`Context window, ${pct}% used`}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-level={level}
          onClick={() => setOpen((o) => !o)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" className="context-ring">
            <circle className="context-ring-track" cx="8" cy="8" r={R} strokeWidth={TRACK} fill="none" />
            <circle
              className="context-ring-fill"
              cx="8"
              cy="8"
              r={R}
              strokeWidth={STROKE}
              fill="none"
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE * (1 - fill)}
              transform="rotate(-90 8 8)"
            />
          </svg>
        </button>
      </Tooltip>
      {open && (
        <ContextPopover
          {...props}
          pct={pct}
          level={level}
          fill={fill}
          anchor={trigger.current}
          onClose={(back) => {
            setOpen(false);
            if (back) trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}

function ContextPopover({
  used,
  total,
  assumed,
  model,
  compactBlocked,
  compacting,
  onCompact,
  autoCompact,
  onDevice,
  onAutoCompact,
  pct,
  level,
  fill,
  anchor,
  onClose
}: ContextMeterProps & {
  pct: number;
  level: 'ok' | 'warn' | 'full';
  fill: number;
  anchor: HTMLElement | null;
  onClose: (back: boolean) => void;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // Over its ring (else under it), kept inside the window, and ending at the ring's right edge as the composer's menus do.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !anchor) return;
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.max(EDGE, Math.min(r.right - w, window.innerWidth - w - EDGE));
    const above = r.top - GAP - h;
    const top = above >= EDGE ? above : Math.min(r.bottom + GAP, window.innerHeight - h - EDGE);
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  });
  useEffect(() => {
    openMenus.count++;
    // It opens with the keyboard's focus in it, so its controls follow on Tab.
    box.current?.focus();
    const inside = (t: EventTarget | null) => t instanceof Node && (!!box.current?.contains(t) || !!anchor?.contains(t));
    // A press outside puts it away and leaves focus where the press put it; its own ring toggles it.
    const press = (e: PointerEvent) => !inside(e.target) && close.current(false);
    const away = () => close.current(false);
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('resize', away);
    window.addEventListener('blur', away);
    return () => {
      openMenus.count--;
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('resize', away);
      window.removeEventListener('blur', away);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const blocked = compacting ? 'Compacting the conversation…' : compactBlocked;
  return createPortal(
    <div
      ref={box}
      className="menu context-popover"
      role="dialog"
      aria-labelledby={`${id}-title`}
      tabIndex={-1}
      style={{ position: 'fixed', left: pos?.left ?? 0, top: pos?.top ?? 0, opacity: pos ? undefined : 0 }}
      onKeyDown={(e) => {
        // Its keys stay in it: never the editor's shortcuts, nor the message's.
        e.stopPropagation();
        if (isImeComposing(e)) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          close.current(true);
          return;
        }
        // Tab past its last control, or back past its first, returns to the ring, so the keyboard goes on from there
        // rather than from the end of the window, where the popover is drawn.
        if (e.key === 'Tab') {
          const stops = [...(box.current?.querySelectorAll<HTMLElement>('button, [tabindex]') ?? [])].filter(
            (el) => (el.tabIndex >= 0 || el === document.activeElement) && el !== box.current
          );
          const at = stops.indexOf(document.activeElement as HTMLElement);
          if ((e.shiftKey && at <= 0) || (!e.shiftKey && at === stops.length - 1)) {
            e.preventDefault();
            close.current(true);
          }
        }
      }}
      onBlur={(e) => {
        // Tabbing out of it puts it away, as leaving any popover does.
        const to = e.relatedTarget;
        if (to instanceof Node && !box.current?.contains(to) && to !== anchor) close.current(false);
      }}
    >
      <div className="context-popover-head">
        <h3 id={`${id}-title`}>Context window</h3>
        <span className={`context-popover-pct ${level}`}>{pct}% used</span>
      </div>
      <div
        className={`context-bar ${level}`}
        role="progressbar"
        aria-labelledby={`${id}-title`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, pct)}
        aria-valuetext={`${pct}% used`}
      >
        <span style={{ width: `${fill * 100}%` }} />
      </div>
      <p className="context-popover-count">
        {formatTokens(used)} of {formatTokens(total)} tokens
      </p>
      <p className="context-popover-note">
        Estimated for your next message, in the context window of {model}
        {assumed ? ' (its size assumed)' : ''}. Compacting shortens the older messages to a summary, leaving more of the window for the
        work.
      </p>
      <Tooltip state={blocked ?? undefined}>
        <button
          type="button"
          className="btn sm context-compact"
          disabled={!!blocked}
          onClick={() => {
            if (blocked) return;
            onCompact();
          }}
        >
          <Minimize2 aria-hidden="true" /> {compacting ? 'Compacting…' : 'Compact conversation'}
        </button>
      </Tooltip>
      {blocked && (
        <p className="context-popover-note context-blocked" aria-hidden="true">
          {blocked}
        </p>
      )}
      <div className="context-auto">
        <span id={`${id}-auto`}>Compact automatically at</span>
        <Segmented
          labelledBy={`${id}-auto`}
          value={String(autoCompactAt(autoCompact, total, onDevice) ?? 'off')}
          // Nothing chosen, the share shown is this window's default: choosing it saves it, so another model keeps it.
          reselect={autoCompact === null}
          options={[{ value: 'off', label: 'Off' }, ...AUTO_COMPACT_THRESHOLDS.map((t) => ({ value: String(t), label: `${t}%` }))]}
          onChange={(v) => onAutoCompact(v === 'off' ? 'off' : (Number(v) as AutoCompactThreshold))}
        />
      </div>
    </div>,
    document.body
  );
}

/** Where the conversation was compacted (#4543): a quiet rule across the log after the last message it took in. */
export function CompactionMarker() {
  return (
    <p className="chat-compacted">
      <Minimize2 aria-hidden="true" />
      <span>Conversation compacted: the AI hears the messages above as a summary</span>
    </p>
  );
}
