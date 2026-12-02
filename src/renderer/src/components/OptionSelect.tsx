/**
 * A select whose options each carry a mark, a name, a line saying what the option is and, at the end, its state: a
 * select-only combobox (WAI-ARIA APG). For a choice with a good default that most people keep, where each option
 * needs a word of explanation that a native select can't show (where a website publishes, say). With few options
 * whose comparison is the point, radio cards (Segmented `cards`) are the better control.
 *
 * Focus stays on the button; the open list's highlighted option is its `aria-activedescendant`. Closed: Down, Up,
 * Enter, Space and Alt+Down open it at the chosen option, Home and End at the first and last, and typing opens it at
 * the first option whose name starts so. Open: Up, Down, Home, End, Page Up and Page Down move, typing jumps, Enter
 * and Space choose and close, Alt+Up chooses and closes, Tab chooses the option the keys moved to (not one the pointer
 * only passed over) and moves on, Escape closes and changes nothing.
 * An unavailable option is still listed and reached by the keys, with its reason as its visible state, and it is never
 * chosen. A click on an option chooses it; a click elsewhere closes the list.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { isImeComposing } from '../lib/ime';

export interface OptionSelectOption<T extends string> {
  value: T;
  /** The option's name: what the button shows and what typing finds it by. */
  label: string;
  icon?: ReactNode;
  /** A word beside the name, such as Recommended. */
  badge?: string;
  /** In the list, a line under the name saying what the option is. */
  detail?: ReactNode;
  /** At the end of its row and of the button: Connected, say, or why it is unavailable. */
  status?: string;
  /** Options with the same group are listed together under its name, in the order the groups first appear. */
  group?: string;
  /** Listed and reachable by the keys, never chosen: `status` says why. */
  disabled?: boolean;
}

export function OptionSelect<T extends string>({ value, options, onChange, labelledBy, describedBy, disabled, className, testId, onOpenChange }: { value: T; options: Array<OptionSelectOption<T>>; onChange: (v: T) => void; /** The visible label's ID: the select is named by it. */ labelledBy: string; describedBy?: string; disabled?: boolean; className?: string; testId?: string; /** The list opened or closed. */ onOpenChange?: (open: boolean) => void }) {
  const id = useId();
  const listId = `${id}-list`;
  const optionId = (i: number) => `${id}-o${i}`;
  const [open, setOpenState] = useState(false);
  const [active, setActive] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  // The highlighted option was reached by the keys, not the pointer passing over it: only then does Tab choose it.
  const keyed = useRef(false);
  const chosen = Math.max(0, options.findIndex((o) => o.value === value));
  const current = options[chosen];

  const setOpen = (o: boolean) => {
    setOpenState(o);
    onOpenChange?.(o);
  };
  const show = (at = chosen) => {
    if (disabled || !options.length) return;
    keyed.current = false;
    setActive(Math.max(0, Math.min(options.length - 1, at)));
    setOpen(true);
  };
  const choose = (i: number) => {
    const o = options[i];
    if (!o || o.disabled) return false;
    if (o.value !== value) onChange(o.value);
    // Back to the button, wherever the list scrolled the dialog to.
    requestAnimationFrame(() => button.current?.scrollIntoView({ block: 'nearest' }));
    return true;
  };
  // Disabled while open (a publish starting, say): the list goes with it.
  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled]); // eslint-disable-line react-hooks/exhaustive-deps
  // The highlighted option kept in view, the list itself too when it opens below the fold of a scrolling dialog.
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector(`#${CSS.escape(optionId(active))}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (open) list.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  /** The next option whose name starts with what has been typed in the last moment, from the one after `from`. */
  const typeAhead = (key: string, from: number): number => {
    const now = performance.now();
    const t = typed.current;
    t.text = now - t.at < 700 ? t.text + key.toLowerCase() : key.toLowerCase();
    t.at = now;
    // The same letter pressed again steps through the options that start with it.
    const repeat = t.text.length > 1 && [...t.text].every((c) => c === t.text[0]);
    const needle = repeat ? t.text[0] : t.text;
    const start = repeat || t.text.length === 1 ? from + 1 : from;
    for (let n = 0; n < options.length; n++) {
      const i = (start + n) % options.length;
      if (options[i].label.toLowerCase().startsWith(needle)) return i;
    }
    return -1;
  };

  const keys = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (isImeComposing(e) || disabled) return;
    const last = options.length - 1;
    const printable = e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') show();
      else if (e.key === 'Home') (show(0), (keyed.current = true));
      else if (e.key === 'End') (show(last), (keyed.current = true));
      else if (printable) {
        const at = typeAhead(e.key, chosen);
        show(at < 0 ? chosen : at);
        // A name typed is a choice the keys made: Tab takes it.
        if (at >= 0) keyed.current = true;
      } else return;
      e.preventDefault();
      return;
    }
    const moves = ['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'];
    if (moves.includes(e.key) || printable) keyed.current = true;
    if (e.key === 'ArrowDown' && e.altKey) setActive(active);
    else if (e.key === 'ArrowUp' && e.altKey) {
      choose(active);
      setOpen(false);
    } else if (e.key === 'ArrowDown') setActive(Math.min(last, active + 1));
    else if (e.key === 'ArrowUp') setActive(Math.max(0, active - 1));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(last);
    else if (e.key === 'PageDown') setActive(Math.min(last, active + 10));
    else if (e.key === 'PageUp') setActive(Math.max(0, active - 10));
    else if (e.key === 'Enter' || e.key === ' ') {
      // An unavailable option keeps the list open: its reason is what the author reads.
      if (choose(active)) setOpen(false);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === 'Tab') {
      // An option the keys moved to is chosen as focus moves on; one the pointer only passed over is not.
      if (keyed.current) choose(active);
      setOpen(false);
      return;
    } else if (printable) {
      const at = typeAhead(e.key, active);
      if (at >= 0) setActive(at);
    } else return;
    e.preventDefault();
  };

  const groups = [...new Set(options.map((o) => o.group ?? ''))];
  const row = (o: OptionSelectOption<T>) => {
    const i = options.indexOf(o);
    return (
      <div
        key={o.value}
        id={optionId(i)}
        role="option"
        aria-selected={i === chosen}
        aria-disabled={o.disabled || undefined}
        aria-labelledby={`${optionId(i)}-name`}
        aria-describedby={o.detail || o.status ? `${optionId(i)}-about` : undefined}
        className={`option-select-option${i === active ? ' is-active' : ''}${i === chosen ? ' is-chosen' : ''}`}
        // The button keeps focus: a press chooses without the list closing on blur first.
        onMouseDown={(e) => e.preventDefault()}
        onMouseMove={() => i !== active && ((keyed.current = false), setActive(i))}
        onClick={() => {
          if (!choose(i)) return;
          setOpen(false);
          button.current?.focus();
        }}
      >
        <span className="option-select-mark" aria-hidden>
          {o.icon}
        </span>
        <span className="option-select-text">
          <span className="option-select-name" id={`${optionId(i)}-name`}>
            {o.label}
            {o.badge && <span className="option-select-badge"> {o.badge}</span>}
          </span>
          <span id={`${optionId(i)}-about`} className="option-select-about">
            {o.detail && <span className="option-select-detail">{o.detail}</span>}
            {/* The chosen mark sits in front of the row's state, at the same edge on every row, so the chosen host
                reads as one mark. An unavailable option's detail is its reason: its state would say it again. */}
            {(i === chosen || (o.status && !o.disabled)) && (
              <span className="option-select-state">
                {i === chosen && <Check className="option-select-check" aria-hidden />}
                {o.status && !o.disabled && <span className="option-select-status">{o.status}</span>}
              </span>
            )}
          </span>
        </span>
      </div>
    );
  };

  return (
    <div
      className={`option-select${open ? ' is-open' : ''}${className ? ` ${className}` : ''}`}
      data-testid={testId}
      onBlur={(e) => {
        if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        role="combobox"
        className="option-select-button"
        aria-labelledby={`${labelledBy} ${id}-value`}
        // Its state (Connected, Publishing here) is read with it, before what is said under it.
        aria-describedby={[current?.status ? `${id}-status` : '', describedBy ?? ''].filter(Boolean).join(' ') || undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? optionId(active) : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={keys}
      >
        {current && (
          <>
            <span className="option-select-mark" aria-hidden>
              {current.icon}
            </span>
            <span className="option-select-name" id={`${id}-value`}>
              {current.label}
              {current.badge && <span className="option-select-badge"> {current.badge}</span>}
            </span>
            {current.status && (
              <span className="option-select-status" id={`${id}-status`}>
                {current.status}
              </span>
            )}
          </>
        )}
        <ChevronDown className="option-select-chevron" aria-hidden />
      </button>
      {/* Always mounted, so the button always controls a list; shown while open. */}
      {/* Never focused: a press anywhere in it (a group's name, its padding) leaves focus on the button, whose keys work it. */}
      <div ref={list} className="option-select-list" role="listbox" id={listId} aria-labelledby={labelledBy} hidden={!open} onMouseDown={(e) => e.preventDefault()}>
        {groups.length > 1
          ? groups.map((g, gi) => (
              <div key={g} role="group" aria-labelledby={`${id}-g${gi}`} className="option-select-group">
                <span className="option-select-group-name" id={`${id}-g${gi}`}>
                  {g}
                </span>
                {options.filter((o) => (o.group ?? '') === g).map(row)}
              </div>
            ))
          : options.map(row)}
      </div>
    </div>
  );
}
