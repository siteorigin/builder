import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import type { ChatMention } from '@shared/api';
import { lineRange } from '@shared/chat-mentions';
import { CHIP_SEARCH_FROM, filterChipRows } from '../../lib/chatMentions';
import { isImeComposing } from '../../lib/ime';
import { openMenus } from '../../components/ui';
import { resolveCssColor } from '../../lib/color';

/** A colour token's swatch: the colour as the browser reads it, or a struck-through empty square when it can't. */
export function TokenSwatch({ color }: { color: string }) {
  const c = resolveCssColor(color);
  return (
    <span
      className={`mention-swatch${c ? '' : ' none'}`}
      aria-hidden="true"
      style={c ? { background: `rgb(${Math.round(c.r)} ${Math.round(c.g)} ${Math.round(c.b)} / ${c.a})` } : undefined}
    />
  );
}

/**
 * The popover a chip in the AI chat composer opens when clicked, or with Alt+Down at it (#4544): a design token's lists
 * the other tokens of its group to swap it for, a component's lists its props, variant options and slots to attach
 * after it. It opens over the chip, takes the keys while it is open (its search when the list is long, else the list),
 * and puts the cursor back in the message when a row is chosen or Escape puts it away. A press outside it puts it
 * away and leaves focus where the press put it.
 */

/** One row of a chip popover. */
export interface ChipRow {
  key: string;
  label: string;
  detail?: string;
  /** The heading it is listed under: rows of one group are listed together. */
  group?: string;
  /** A colour token's colour, for its swatch. */
  swatch?: string;
  /** The item the chip names now: checked. */
  current?: boolean;
}

/** Where a chip is on screen: the line of it that was clicked. */
export type ChipAnchor = { left: number; top: number; width: number; height: number };

const EDGE = 8;
const GAP = 4;

/** The shell: placed over its chip (else under it), kept inside the window, and put away as described above. */
function ChipShell({
  anchor,
  box: chipBox,
  label,
  onClose,
  children
}: {
  anchor: ChipAnchor;
  /** The message box the chip is in: only a scroll that moves it moves the chip. */
  box: HTMLElement | null;
  label: string;
  /** `back`: the cursor goes back into the message (Escape, Tab); otherwise focus stays where it went. */
  onClose: (back: boolean) => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    // It opens from its chip toward the reading direction: from the chip's left edge, or in right-to-left its right.
    const from = getComputedStyle(el).direction === 'rtl' ? anchor.left + anchor.width - w : anchor.left;
    const left = Math.max(EDGE, Math.min(from, window.innerWidth - w - EDGE));
    const above = anchor.top - GAP - h;
    const top = above >= EDGE ? above : Math.min(anchor.top + anchor.height + GAP, window.innerHeight - h - EDGE);
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  });
  useEffect(() => {
    openMenus.count++;
    const inside = (t: EventTarget | null) => t instanceof Node && !!box.current?.contains(t);
    const press = (e: PointerEvent) => !inside(e.target) && close.current(false);
    // A scroll that moves its chip (the message box's own, or anything holding it) puts it away rather than leaving it
    // pointing at nothing. Others, such as the conversation following a reply, and its own list, leave it be.
    const scroll = (e: Event) =>
      !inside(e.target) &&
      (e.target === document || (e.target instanceof Node && !!chipBox && e.target.contains(chipBox))) &&
      close.current(false);
    const away = () => close.current(false);
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', away);
    window.addEventListener('blur', away);
    return () => {
      openMenus.count--;
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', away);
      window.removeEventListener('blur', away);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return createPortal(
    <div
      ref={box}
      className="menu chip-popover"
      role="dialog"
      aria-label={label}
      // Until it is measured it is drawn unseen where its chip is, never hidden, so its search or list can take the keys at once.
      style={{ position: 'fixed', left: pos?.left ?? anchor.left, top: pos?.top ?? anchor.top, opacity: pos ? undefined : 0 }}
      onKeyDown={(e) => {
        // Its keys stay in it: never the editor's shortcuts, nor the message's.
        e.stopPropagation();
        if (isImeComposing(e)) return;
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          close.current(true);
        }
      }}
    >
      {children}
    </div>,
    document.body
  );
}

/**
 * A list to choose one row from, with a search once it is longer than CHIP_SEARCH_FROM: the arrows, Home and End move
 * through it, Enter or a click chooses, and it starts at the row checked as current.
 */
export function ChipList({
  anchor,
  box,
  label,
  rows,
  empty,
  onPick,
  onClose,
  footer
}: {
  anchor: ChipAnchor;
  box: HTMLElement | null;
  label: string;
  rows: ChipRow[];
  empty: string;
  onPick: (row: ChipRow) => void;
  onClose: (back: boolean) => void;
  footer?: ReactNode;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const searchable = rows.length > CHIP_SEARCH_FROM;
  const shown = searchable ? filterChipRows(rows, query) : rows;
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      rows.findIndex((r) => r.current)
    )
  );
  const at = Math.min(active, Math.max(0, shown.length - 1));
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const optionId = (i: number) => `${id}-o${i}`;
  useEffect(() => {
    (searchable ? search.current : list.current)?.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    document.getElementById(optionId(at))?.scrollIntoView({ block: 'nearest' });
  }, [at, query]); // eslint-disable-line react-hooks/exhaustive-deps
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    if (isImeComposing(e) || e.altKey || e.metaKey || e.ctrlKey) return;
    const last = shown.length - 1;
    const to =
      e.key === 'ArrowDown'
        ? at >= last
          ? 0
          : at + 1
        : e.key === 'ArrowUp'
          ? at <= 0
            ? last
            : at - 1
          : e.key === 'Home' && !searchable
            ? 0
            : e.key === 'End' && !searchable
              ? last
              : null;
    if (to !== null) {
      e.preventDefault();
      if (last >= 0) setActive(to);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat && shown[at]) onPick(shown[at]);
    }
  };
  const groups: Array<{ name: string | undefined; from: number; rows: ChipRow[] }> = [];
  shown.forEach((r, i) => {
    const g = groups.at(-1);
    if (g && g.name === r.group) g.rows.push(r);
    else groups.push({ name: r.group, from: i, rows: [r] });
  });
  const activeId = shown.length ? optionId(at) : undefined;
  return (
    <ChipShell anchor={anchor} box={box} label={label} onClose={onClose}>
      {searchable && (
        <input
          ref={search}
          className="input chip-search"
          type="text"
          role="combobox"
          aria-label={`Search ${label.toLowerCase()}`}
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          placeholder="Search…"
          value={query}
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={keys}
        />
      )}
      <div
        ref={list}
        id={`${id}-list`}
        role="listbox"
        aria-label={label}
        tabIndex={searchable ? -1 : 0}
        aria-activedescendant={searchable ? undefined : activeId}
        className="chip-list"
        onKeyDown={searchable ? undefined : keys}
        // A press on a row never takes focus from the search.
        onMouseDown={(e) => searchable && e.preventDefault()}
      >
        {shown.length === 0 ? (
          <div className="mention-empty" role="presentation">
            {empty}
          </div>
        ) : (
          groups.map((g) => (
            <div key={`${g.name ?? ''}-${g.from}`} role="group" aria-labelledby={g.name ? `${id}-g${g.from}` : undefined}>
              {g.name && (
                <div id={`${id}-g${g.from}`} role="presentation" className="menu-label">
                  {g.name}
                </div>
              )}
              {g.rows.map((r, j) => {
                const i = g.from + j;
                return (
                  <div
                    key={r.key}
                    id={optionId(i)}
                    role="option"
                    // Selected is the item the chip names now; the row the keys are on is the active descendant.
                    aria-selected={!!r.current}
                    className={`menu-item chip-row${i === at ? ' focused' : ''}${r.current ? ' current' : ''}`}
                    onMouseMove={() => i !== at && setActive(i)}
                    onClick={() => onPick(r)}
                  >
                    {r.swatch !== undefined && <TokenSwatch color={r.swatch} />}
                    <span className="grow">{r.label}</span>
                    {r.detail && <span className="hint">{r.detail}</span>}
                    <span className="chip-check" aria-hidden="true">
                      {r.current && <Check />}
                    </span>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
      {footer}
    </ChipShell>
  );
}

/**
 * A value to attach for one of a component's props: one line of words, which go to the AI as they are typed. Enter
 * attaches them, Escape goes back to the list.
 */
export function ChipValue({
  anchor,
  box,
  label,
  onAttach,
  onBack,
  onClose
}: {
  anchor: ChipAnchor;
  box: HTMLElement | null;
  label: string;
  onAttach: (value: string) => void;
  onBack: () => void;
  onClose: (back: boolean) => void;
}) {
  const id = useId();
  const [value, setValue] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  return (
    <ChipShell anchor={anchor} box={box} label={label} onClose={onClose}>
      <form
        className="chip-value"
        // Escape, from the value or a button, goes back to the list. Tab moves between the value and its buttons, round
        // within the form, rather than putting it away.
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !isImeComposing(e)) {
            e.preventDefault();
            e.stopPropagation();
            onBack();
            return;
          }
          if (e.key !== 'Tab' || e.altKey || e.metaKey || e.ctrlKey) return;
          e.stopPropagation();
          const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('input, button:not(:disabled)')];
          const i = stops.indexOf(document.activeElement as HTMLElement);
          const to = e.shiftKey ? (i <= 0 ? stops.length - 1 : i - 1) : i >= stops.length - 1 ? 0 : i + 1;
          e.preventDefault();
          stops[to]?.focus();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) onAttach(value.trim());
        }}
      >
        <label htmlFor={`${id}-v`} className="menu-label">
          {label}
        </label>
        <input
          ref={input}
          id={`${id}-v`}
          className="input"
          type="text"
          value={value}
          placeholder="Value"
          onChange={(e) => setValue(e.target.value)}
        />
        <div className="chip-value-actions">
          <button type="button" className="btn btn-sm btn-ghost" onClick={onBack}>
            Back
          </button>
          <button type="submit" className="btn btn-sm btn-primary" disabled={!value.trim()}>
            Attach
          </button>
        </div>
      </form>
    </ChipShell>
  );
}

/** A file or code chip as its preview shows it (#4545). */
export type CodeChipMention = Extract<ChatMention, { kind: 'file' | 'code' }>;

/** What a file or code chip names, in words: "Lines 12–20 of src/lib/Hero.svelte", or the file's path. */
export const codeChipSaid = (m: CodeChipMention): string =>
  m.kind === 'code' ? `${m.startLine === m.endLine ? 'Line' : 'Lines'} ${lineRange(m.startLine, m.endLine)} of ${m.path}` : m.path;

/**
 * The preview of a file or code chip (#4545): the file's project path, and for code the lines' range and their exact
 * text, as they were added. Opened by pointing at the chip (`peek`: it never takes focus, and goes when the pointer
 * leaves), or by a click or Alt+Down, when its code takes focus so the keys scroll it, and Escape puts it away.
 */
export function CodePreview({
  anchor,
  box,
  mention,
  peek = false,
  onClose
}: {
  anchor: ChipAnchor;
  box: HTMLElement | null;
  mention: CodeChipMention;
  peek?: boolean;
  onClose: (back: boolean) => void;
}) {
  const code = useRef<HTMLPreElement>(null);
  const head = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!peek) (code.current ?? head.current)?.focus({ preventScroll: true });
  }, [peek]);
  const lines = mention.kind === 'code' ? mention.endLine - mention.startLine + 1 : 0;
  return (
    <ChipShell anchor={anchor} box={box} label={codeChipSaid(mention)} onClose={onClose}>
      <div className={`code-preview${peek ? ' peek' : ''}`} dir="ltr">
        <div className="code-preview-head" ref={head} tabIndex={mention.kind === 'code' || peek ? undefined : -1}>
          <span className="code-preview-path">{mention.path}</span>
          {mention.kind === 'code' && (
            <span className="hint">
              {mention.startLine === mention.endLine ? 'Line' : 'Lines'} {lineRange(mention.startLine, mention.endLine)}
            </span>
          )}
        </div>
        {mention.kind === 'code' && (
          <pre
            ref={code}
            className="code-preview-code"
            tabIndex={peek ? undefined : 0}
            aria-label={`${lines === 1 ? '1 line' : `${lines} lines`} of code`}
          >
            {mention.code ?? ''}
          </pre>
        )}
      </div>
    </ChipShell>
  );
}
