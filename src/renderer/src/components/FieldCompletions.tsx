/**
 * Completions in a field of CSS (#4629), the site's Custom CSS: the site's variables inside `var(` and as a declaration's
 * name, with a swatch for a colour and the value each comes to, and in a selector the classes the field's own CSS names
 * before those of the site's other stylesheets. A list under the caret, as the code editor's, for a textarea: it opens
 * as a name is typed (or with Ctrl+Space), arrows move through it, Enter or Tab puts the one picked in place, and Escape
 * puts it away without leaving or discarding the field.
 */
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { parseCode } from '../lib/code-field-language';
import { completionSpot, declaredVariables, stylesheetClasses, type CompletionSpot } from '../lib/project-completions';
import { useProjectIndex } from '../lib/project-index';
import { colorOf } from './project-completions';

/** A line of a field of code and the space above the first, as CodePaint draws them. */
const LINE = 18;
const PAD = 8;
/** The most entries listed: the rest are reached by typing more of the name. */
const MOST = 50;

interface Option {
  label: string;
  detail: string;
  swatch: string | null;
}

interface Open {
  from: number;
  to: number;
  options: Option[];
  active: number;
  top: number;
  left: number;
}

/** The entries for what is typed: those it starts first, then those it is in, each list in its own order. */
function matching<T extends { label: string }>(options: T[], typed: string): T[] {
  const t = typed.toLowerCase();
  const starts = options.filter((o) => o.label.toLowerCase().startsWith(t));
  const within = options.filter((o) => !o.label.toLowerCase().startsWith(t) && o.label.toLowerCase().includes(t));
  return [...starts, ...within].slice(0, MOST);
}

/** How wide a character of the field's code is, in pixels. */
function charWidth(el: HTMLElement): number {
  const canvas = document.createElement('canvas').getContext('2d');
  if (!canvas) return 7.2;
  canvas.font = getComputedStyle(el).font;
  return canvas.measureText('0'.repeat(20)).width / 20 || 7.2;
}

export function FieldCompletions({ input }: { input: RefObject<HTMLTextAreaElement | null> }) {
  const index = useProjectIndex(true);
  const indexRef = useRef(index);
  indexRef.current = index;
  const [open, setOpen] = useState<Open | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const host = useRef<HTMLSpanElement>(null);
  const listId = useId();

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    let seen = el.value;
    const close = () => setOpen(null);

    const options = (text: string, spot: Extract<CompletionSpot, { kind: 'variable' | 'class' }>): Option[] => {
      const typed = text.slice(spot.from, spot.to);
      const { variables, classes } = indexRef.current;
      if (spot.kind === 'variable') {
        // What the field declares as it stands is the field's own: the saved Custom CSS is the site's older copy of it.
        const own = declaredVariables(text)
          .filter(([name]) => name !== typed)
          .map(([name, value]) => ({ label: name, detail: value, swatch: colorOf(value) }));
        const site = variables
          .filter((v) => v.source !== 'Custom CSS' && !own.some((o) => o.label === v.name))
          .map((v) => ({ label: v.name, detail: v.resolved, swatch: colorOf(v.resolved) }));
        return matching([...own, ...site], typed);
      }
      const own = stylesheetClasses(text.slice(0, spot.from) + text.slice(spot.to)).map((name) => ({
        label: name,
        detail: 'Custom CSS',
        swatch: null
      }));
      const mine = new Set(own.map((o) => o.label));
      const site = classes
        .filter((c) => c.source !== 'Custom CSS' && !mine.has(c.name))
        .map((c) => ({ label: c.name, detail: c.source, swatch: null }));
      return matching([...own, ...site], typed);
    };

    const ask = (explicit: boolean) => {
      if (el.readOnly || el.disabled || el.selectionStart !== el.selectionEnd) return close();
      const text = el.value;
      const caret = el.selectionStart;
      const spot = completionSpot(parseCode('css', text), caret);
      if (!spot || (spot.kind !== 'variable' && spot.kind !== 'class')) return close();
      const list = options(text, { ...spot, to: caret } as typeof spot);
      if (!list.length || (!explicit && list.length === 1 && list[0].label === text.slice(spot.from, caret))) return close();
      const box = host.current?.parentElement;
      if (!box) return close();
      const before = text.slice(0, spot.from).split('\n');
      const tab = parseInt(getComputedStyle(el).tabSize, 10) || 2;
      let column = 0;
      for (const ch of before[before.length - 1]) column = ch === '\t' ? column + tab - (column % tab) : column + 1;
      const r = el.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const padLeft = parseFloat(getComputedStyle(el).paddingLeft) || 0;
      setOpen({
        from: spot.from,
        to: spot.to,
        options: list,
        active: 0,
        top: r.top - b.top + PAD + before.length * LINE - el.scrollTop + 2,
        left: Math.max(0, r.left - b.left + padLeft + column * charWidth(el) - el.scrollLeft - 22)
      });
    };

    const accept = (i: number) => {
      const o = openRef.current;
      const pick = o?.options[i];
      if (!o || !pick) return;
      setOpen(null);
      el.focus();
      el.setSelectionRange(o.from, Math.max(o.to, el.selectionEnd));
      // Inserted as typing is, so the field hears it and the textarea's own Undo takes it back.
      document.execCommand('insertText', false, pick.label);
    };

    // Typing moves the caret, so `selectionchange` hears of it; a caret moved without typing puts the list away.
    const moved = () => {
      if (document.activeElement !== el) return;
      const typed = el.value !== seen;
      seen = el.value;
      if (typed) ask(false);
      else if (openRef.current) {
        const o = openRef.current;
        if (el.selectionStart !== el.selectionEnd || el.selectionStart < o.from || el.selectionStart > o.to) close();
      }
    };

    const key = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === ' ' && e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        ask(true);
        return;
      }
      const o = openRef.current;
      if (!o) return;
      const move = (to: number) => setOpen({ ...o, active: (to + o.options.length) % o.options.length });
      const spend = () => {
        e.preventDefault();
        // Only the list hears it: the field's Enter, and Escape's discard or the dialog's close, are not run.
        e.stopPropagation();
      };
      if (e.key === 'ArrowDown') (spend(), move(o.active + 1));
      else if (e.key === 'ArrowUp') (spend(), move(o.active - 1));
      else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) (spend(), accept(o.active));
      else if (e.key === 'Escape') (spend(), close());
    };

    const pressed = (e: MouseEvent) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]');
      if (!li || !host.current?.contains(li)) return;
      // The field keeps focus, so its text is not saved and left as the entry is picked.
      e.preventDefault();
      accept(Number(li.dataset.index));
    };

    document.addEventListener('selectionchange', moved);
    el.addEventListener('keydown', key);
    el.addEventListener('blur', close);
    el.addEventListener('scroll', close);
    const list = host.current;
    list?.addEventListener('mousedown', pressed);
    return () => {
      document.removeEventListener('selectionchange', moved);
      el.removeEventListener('keydown', key);
      el.removeEventListener('blur', close);
      el.removeEventListener('scroll', close);
      list?.removeEventListener('mousedown', pressed);
    };
  }, [input]);

  // The field names the list it controls and the entry picked in it, so a screen reader follows the arrows through it.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.setAttribute('aria-autocomplete', 'list');
    if (open) {
      el.setAttribute('aria-controls', listId);
      el.setAttribute('aria-activedescendant', `${listId}-${open.active}`);
    } else {
      el.removeAttribute('aria-controls');
      el.removeAttribute('aria-activedescendant');
    }
  }, [input, open, listId]);

  useEffect(() => {
    if (!open) return;
    host.current?.querySelector(`[data-index="${open.active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  return (
    <span ref={host} className="field-completions-host">
      {open && (
        <ul className="field-completions" role="listbox" id={listId} aria-label="Suggestions" style={{ top: open.top, left: open.left }}>
          {open.options.map((o, i) => (
            <li key={o.label} id={`${listId}-${i}`} role="option" aria-selected={i === open.active} data-index={i}>
              {o.swatch && <span className="field-completions-swatch" style={{ background: o.swatch }} aria-hidden="true" />}
              <span className="field-completions-label">{o.label}</span>
              <span className="field-completions-detail">{o.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
