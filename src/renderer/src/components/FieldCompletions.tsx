/**
 * Completions in a field of CSS (#4629), the site's Custom CSS: the site's variables inside `var(` and as a declaration's
 * name, with a swatch for a colour and the value each comes to, and in a selector the classes the field's own CSS names
 * before those of the site's other stylesheets. A list under the caret, as the code editor's, for a textarea: it opens
 * as a name is typed (or with Ctrl+Space), arrows move through it, Enter or Tab puts the one picked in place, and Escape
 * puts it away without leaving or discarding the field.
 */
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { parseCode } from '../lib/code-field-language';
import { completionSpot, declaredVariables, resolveValue, stylesheetClasses, type CompletionSpot } from '../lib/project-completions';
import { useProjectIndex } from '../lib/project-index';
import { colorOf } from './project-completions';

/** A line of a field of code and the space above the first, as CodePaint draws them. */
const LINE = 18;
const PAD = 8;
/** The list's tallest, as primitives.css draws it (.field-completions). */
const LIST_HEIGHT = 10 * 22 + 8;
/** The list's widest, as primitives.css draws it (.field-completions). */
const LIST_WIDTH = 420;
/** The most entries listed: the rest are reached by typing more of the name. */
const MOST = 50;

interface Option {
  label: string;
  /** What a variable comes to, or nothing for a class. */
  detail: string;
  /** Where it is declared or styled: a token, a stylesheet, the field itself. */
  source: string;
  swatch: string | null;
}

interface Open {
  from: number;
  to: number;
  /** The field's text and caret the list was made for. */
  text: string;
  caret: number;
  /** Below the caret's line, from the box's top; or above it, from the box's bottom, when there is no room below. */
  top?: number;
  bottom?: number;
  /** The tallest it may be. */
  height: number;
  options: Option[];
  active: number;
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
    let composing = false;
    /** An Escape that closed the list is still held. */
    let escaping = false;
    /** Shown at once, and known at once to the keys, which can come before React draws it. */
    const show = (next: Open | null) => {
      openRef.current = next;
      setOpen(next);
      return next;
    };
    const close = () => show(null);

    const options = (text: string, spot: Extract<CompletionSpot, { kind: 'variable' | 'class' }>): Option[] => {
      const typed = text.slice(spot.from, spot.to);
      // The whole name being declared, the part after the caret included (`--ac|cent: red`).
      const declared = /^--[\w-]*/.exec(text.slice(spot.from))?.[0];
      const { variables, classes } = indexRef.current;
      if (spot.kind === 'variable') {
        // What the field declares as it stands is the field's own: the saved Custom CSS is the site's older copy of it.
        // Its variables may read the site's, and the site's may read its: both are followed together.
        const drafted = new Map(declaredVariables(text));
        const values = new Map(variables.filter((v) => v.source !== 'Custom CSS').map((v) => [v.name, v.value]));
        for (const [name, value] of drafted) values.set(name, value);
        const memo = new Map<string, string | null>();
        const option = (label: string, value: string, source: string): Option => {
          const detail = resolveValue(value, values, new Set([label]), memo);
          return { label, detail, source, swatch: colorOf(detail) };
        };
        // The name being declared is not offered to itself; one being read still is, and still counts for the others.
        const own = [...drafted]
          .filter(([name]) => !(spot.declaring && name === declared))
          .map(([name, value]) => option(name, value, 'Custom CSS'));
        const site = variables
          .filter((v) => v.source !== 'Custom CSS' && !drafted.has(v.name))
          .map((v) => option(v.name, v.value, v.source));
        return matching([...own, ...site], typed);
      }
      const own = stylesheetClasses(text.slice(0, spot.from) + text.slice(spot.to)).map((name) => ({
        label: name,
        detail: '',
        source: 'Custom CSS',
        swatch: null
      }));
      const mine = new Set(own.map((o) => o.label));
      const site = classes
        .filter((c) => c.source !== 'Custom CSS' && !mine.has(c.name))
        .map((c) => ({ label: c.name, detail: '', source: c.source, swatch: null }));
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
      // Kept inside the field's column, so it never runs off a narrow panel's edge.
      const room = Math.max(0, b.width - Math.min(LIST_WIDTH, b.width));
      // The caret's line scrolled out of the field's sight, or the panel's: no list it could not be seen choosing from.
      const inField = PAD + (before.length - 1) * LINE - el.scrollTop;
      if (inField < 0 || inField + LINE > el.clientHeight) return close();
      const placed = place(r.top - b.top + inField, b);
      if (!placed) return close();
      return show({
        from: spot.from,
        to: spot.to,
        text,
        caret,
        options: list,
        active: 0,
        ...placed,
        left: Math.min(room, Math.max(0, r.left - b.left + padLeft + column * charWidth(el) - el.scrollLeft - 22))
      });
    };

    /** Below the line starting at `line` (in the box), or above it when what scrolls the field has no room below. */
    const place = (line: number, b: DOMRect): { top?: number; bottom?: number; height: number } | null => {
      let view: Element | null = el.parentElement;
      while (view && !/(auto|scroll)/.test(getComputedStyle(view).overflowY)) view = view.parentElement;
      const v = view?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
      const below = v.bottom - (b.top + line + LINE);
      const above = b.top + line - v.top;
      if (below < 0 || above < 0) return null;
      // As tall as the side it opens on has room for, so no entry it can pick is ever out of sight.
      if (below < LIST_HEIGHT && above > below) return { bottom: b.height - line + 2, height: Math.max(LINE * 2, above - 4) };
      return { top: line + LINE + 2, height: Math.max(LINE * 2, below - 4) };
    };

    const accept = (i: number) => {
      const o = openRef.current;
      const pick = o?.options[i];
      if (!o || !pick) return;
      setOpen(null);
      el.focus();
      // The name the list was made for, the part after the caret included, and nothing past it.
      el.setSelectionRange(o.from, o.to);
      // Inserted as typing is, so the field hears it and the textarea's own Undo takes it back.
      document.execCommand('insertText', false, pick.label);
    };

    // Typing moves the caret, so `selectionchange` hears of it; a caret moved without typing puts the list away.
    const moved = () => {
      // What an input method is still composing is not typed yet.
      if (document.activeElement !== el || composing) return;
      const typed = el.value !== seen;
      seen = el.value;
      if (typed) ask(false);
      else if (openRef.current) {
        const o = openRef.current;
        if (el.selectionStart !== el.selectionEnd || el.selectionStart < o.from || el.selectionStart > o.to) close();
      }
    };

    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      // A held Escape that closed the list is one press: its repeats never reach the field, which would discard.
      if (e.key === 'Escape' && e.repeat && escaping) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key === ' ' && e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        ask(true);
        return;
      }
      let o = openRef.current;
      if (!o) return;
      const spend = () => {
        e.preventDefault();
        // Only the list hears it: the field's Enter, and Escape's discard or the dialog's close, are not run.
        e.stopPropagation();
      };
      // Any Escape with a list showing, up to date or not, puts it away and goes no further, so it never discards the
      // draft as well.
      if (e.key === 'Escape') {
        spend();
        escaping = true;
        // What was typed before it is heard as seen, so its late selection event does not bring the list back.
        seen = el.value;
        close();
        return;
      }
      // Typed on since the list was made (a key can come before the browser says the text changed), or text selected:
      // made again for the field as it is, so a pick never takes in what was typed or selected after it.
      if (o.text !== el.value || o.caret !== el.selectionStart || el.selectionEnd !== el.selectionStart) {
        seen = el.value;
        o = ask(false);
        if (!o) return;
      }
      const at = o;
      const move = (to: number) => show({ ...at, active: (to + at.options.length) % at.options.length });
      // Otherwise only the plain keys: Shift+arrows still select text, and Shift+Tab still leaves the field.
      const plain = !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey;
      if (!plain) return;
      if (e.key === 'ArrowDown') (spend(), move(o.active + 1));
      else if (e.key === 'ArrowUp') (spend(), move(o.active - 1));
      else if (e.key === 'Enter' || e.key === 'Tab') (spend(), accept(o.active));
    };
    const released = (e: KeyboardEvent) => {
      if (e.key === 'Escape') escaping = false;
    };
    const composeStart = () => ((composing = true), close());
    const composeEnd = () => {
      composing = false;
      seen = el.value;
    };

    const pressed = (e: MouseEvent) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]');
      if (!li || !host.current?.contains(li)) return;
      // The field keeps focus, so its text is not saved and left as the entry is picked.
      e.preventDefault();
      // A list made for text that has changed since is put away rather than picked from.
      const o = openRef.current;
      if (!o || o.text !== el.value || o.caret !== el.selectionStart || el.selectionEnd !== el.selectionStart) return void close();
      accept(Number(li.dataset.index));
    };

    document.addEventListener('selectionchange', moved);
    el.addEventListener('keydown', key);
    el.addEventListener('keyup', released);
    el.addEventListener('compositionstart', composeStart);
    el.addEventListener('compositionend', composeEnd);
    el.addEventListener('blur', close);
    el.addEventListener('scroll', close);
    // Scrolled away with the panel around it, it would still take Enter: any scroll but the list's own puts it away.
    const scrolled = (e: Event) => {
      if (openRef.current && !(e.target instanceof Node && host.current?.contains(e.target))) close();
    };
    document.addEventListener('scroll', scrolled, true);
    const list = host.current;
    list?.addEventListener('mousedown', pressed);
    return () => {
      document.removeEventListener('selectionchange', moved);
      el.removeEventListener('keydown', key);
      el.removeEventListener('keyup', released);
      el.removeEventListener('compositionstart', composeStart);
      el.removeEventListener('compositionend', composeEnd);
      el.removeEventListener('blur', close);
      el.removeEventListener('scroll', close);
      document.removeEventListener('scroll', scrolled, true);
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

  // The entry picked stays in the list's view, scrolling the list alone and never the panel around it.
  useEffect(() => {
    if (!open) return;
    const list = host.current?.querySelector<HTMLElement>('.field-completions');
    const row = list?.querySelector<HTMLElement>(`[data-index="${open.active}"]`);
    if (!list || !row) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [open]);

  return (
    <span ref={host} className="field-completions-host">
      {open && (
        <ul
          className="field-completions"
          role="listbox"
          id={listId}
          aria-label="Suggestions"
          style={{ top: open.top, bottom: open.bottom, left: open.left, maxHeight: Math.min(LIST_HEIGHT, open.height) }}
        >
          {open.options.map((o, i) => (
            <li key={o.label} id={`${listId}-${i}`} role="option" aria-selected={i === open.active} data-index={i}>
              {o.swatch && <span className="field-completions-swatch" style={{ background: o.swatch }} aria-hidden="true" />}
              <span className="field-completions-label">{o.label}</span>
              {o.detail && <span className="field-completions-detail">{o.detail}</span>}
              <span className="field-completions-source">{o.source}</span>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
