import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, Palette } from 'lucide-react';
import type { TokenDef } from '@shared/types';
import { followToken } from '@shared/styles';
import { filterChipRows } from '../lib/chatMentions';
import { isImeComposing } from '../lib/ime';
import { openMenus } from '../components/ui';
import { ColorChip } from '../components/ColorPick';
import { placeTokenPicker, popoverRoom } from '../lib/popover-room';

/**
 * The searchable list of site styles a Style value can follow (#4530), opened from the field's connect button or from
 * a chip of a style it already follows. Only the styles the value takes are listed, each with a swatch or a small
 * specimen and the value it writes, so a size or a colour is chosen by what it looks like, not by its name alone. The
 * search takes the keys: the arrows move, Enter or a click chooses, Escape puts it away and gives focus back to where
 * it was opened from; a press anywhere else puts it away and leaves focus where the press put it.
 */

/** One style the picker lists. */
export interface TokenRow {
  id: string;
  label: string;
  group: string;
  /** What it writes, as text: its colour, its size, a text style's size. */
  detail: string;
  /** What its specimen draws: a colour, a length, a corner, a shadow, a font. */
  preview?: { kind: 'color' | 'length' | 'radius' | 'shadow' | 'font' | 'text'; value: string; family?: string };
}

const GROUP_HEADINGS: Record<string, string> = {
  color: 'Colors',
  space: 'Spacing',
  container: 'Page widths',
  radius: 'Corners',
  shadow: 'Shadows',
  border: 'Borders',
  font: 'Fonts',
  text: 'Text styles'
};

/** A site style's value written out for the picker: its own text, a text style's chosen metric, or nothing to show. */
export function tokenDetail(tokens: TokenDef[], id: string, metric?: string): string {
  const v = followToken(tokens, id);
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && 'size' in v) {
    const text = v as unknown as Record<string, unknown>;
    const key = metric === 'line-height' ? 'lineHeight' : metric === 'tracking' ? 'tracking' : 'size';
    const at = text[key];
    return typeof at === 'string' || typeof at === 'number' ? String(at) : '';
  }
  return '';
}

/** The rows for these styles, in the catalogue's order. `metric` lists a text style by that one metric. */
export function tokenRows(tokens: TokenDef[], listed: TokenDef[], metric?: string): TokenRow[] {
  return listed.map((t) => {
    const detail = tokenDetail(tokens, t.id, metric);
    const end = followToken(tokens, t.id);
    // A text style's family, followed to its font when it names one.
    const fam = end && typeof end === 'object' && 'family' in end ? end.family : undefined;
    const famEnd = fam && typeof fam === 'object' && 'token' in fam && typeof fam.token === 'string' ? followToken(tokens, fam.token) : fam;
    const family = typeof famEnd === 'string' ? famEnd : undefined;
    const kind =
      t.group === 'color'
        ? 'color'
        : t.group === 'radius'
          ? 'radius'
          : t.group === 'shadow'
            ? 'shadow'
            : t.group === 'font'
              ? 'font'
              : t.group === 'text'
                ? 'text'
                : t.group === 'space' || t.group === 'container'
                  ? 'length'
                  : undefined;
    // A value that reads another variable can't be drawn in the editor, which has none of the site's.
    const drawable = detail && !/var\(/i.test(detail);
    return {
      id: t.id,
      label: t.label,
      group: t.group,
      detail,
      preview: kind && (drawable || kind === 'color') ? { kind, value: detail, ...(family ? { family } : {}) } : undefined
    };
  });
}

/** A style's swatch or specimen, before its name. */
function TokenSpecimen({ row, color }: { row: TokenRow; color?: string }) {
  const p = row.preview;
  if (p?.kind === 'color') return <ColorChip className="token-specimen" color={color ?? p.value} />;
  const style: CSSProperties | undefined =
    p?.kind === 'length'
      ? { width: `min(${p.value}, 24px)` }
      : p?.kind === 'radius'
        ? { borderRadius: `min(${p.value}, 7px)` }
        : p?.kind === 'shadow'
          ? { boxShadow: p.value }
          : undefined;
  if (p?.kind === 'font' || p?.kind === 'text')
    return (
      <span className="token-specimen is-type" aria-hidden="true" style={{ fontFamily: p.kind === 'font' ? p.value : p.family }}>
        Aa
      </span>
    );
  if (!style) return <Palette className="token-specimen is-glyph" aria-hidden="true" />;
  return <span className={`token-specimen is-${p!.kind}`} aria-hidden="true" style={style} />;
}

const EDGE = 8;
const GAP = 4;

export function TokenPicker({
  anchor,
  label,
  rows,
  current,
  paint,
  onPick,
  onClose
}: {
  /** What it opens from: the connect button, or a chip. */
  anchor: RefObject<HTMLElement | null> | HTMLElement;
  /** What is being chosen, as the field names it ("Min height"). */
  label: string;
  rows: TokenRow[];
  /** The style the value follows now: checked, and where the list starts. */
  current?: string;
  /** A colour style's colour as the value paints it (at a strength), for its swatch. */
  paint?: (id: string) => string;
  onPick: (row: TokenRow) => void;
  /** `back`: focus goes back to where it was opened from (Escape, Tab); otherwise it stays where it went. */
  /** `back`: focus returns to what opened it. `press`: what a press outside it, closing it, landed on. */
  onClose: (back: boolean, press?: EventTarget | null) => void;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [query, setQuery] = useState('');
  const shown = filterChipRows(rows, query);
  const [active, setActive] = useState(() => Math.max(0, current ? rows.findIndex((r) => r.id === current) : 0));
  const at = Math.min(active, Math.max(0, shown.length - 1));
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const anchorEl = () => (anchor instanceof HTMLElement ? anchor : anchor.current);
  const optionId = (i: number) => `${id}-o${i}`;
  // Under what it opens from, else above it, kept inside the editor's workspace: clear of the toolbar, the status bar
  // and the right rail beside the dock (#5221).
  useLayoutEffect(() => {
    const el = box.current;
    const anchored = anchorEl();
    const a = anchored?.getBoundingClientRect();
    if (!el || !a) return;
    const room = popoverRoom(anchored, EDGE);
    // With little room its list scrolls in less height, rather than the picker running over the chrome.
    const tall = `${Math.max(0, room.bottom - room.top)}px`;
    const wide = `${Math.max(0, room.right - room.left)}px`;
    if (el.style.maxHeight !== tall) el.style.maxHeight = tall;
    if (el.style.maxWidth !== wide) el.style.maxWidth = wide;
    const { left, top } = placeTokenPicker(a, { w: el.offsetWidth, h: el.offsetHeight }, room, GAP);
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  });
  useEffect(() => {
    search.current?.focus({ preventScroll: true });
    openMenus.count++;
    const inside = (t: EventTarget | null) => t instanceof Node && !!box.current?.contains(t);
    const press = (e: PointerEvent) => {
      if (inside(e.target)) return;
      // A press on what opened it toggles it: that control closes it itself.
      const a = anchorEl();
      if (a && e.target instanceof Node && a.contains(e.target)) return;
      close.current(false, e.target);
    };
    // The Inspector scrolling carries its field away: it goes too, rather than pointing at nothing.
    const scroll = (e: Event) => !inside(e.target) && close.current(false);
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
  useEffect(() => {
    document.getElementById(optionId(at))?.scrollIntoView({ block: 'nearest' });
  }, [at, query]); // eslint-disable-line react-hooks/exhaustive-deps
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e) || e.altKey || e.metaKey || e.ctrlKey) return;
    const last = shown.length - 1;
    const to = e.key === 'ArrowDown' ? (at >= last ? 0 : at + 1) : e.key === 'ArrowUp' ? (at <= 0 ? last : at - 1) : null;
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
  const groups: Array<{ name: string; from: number; rows: TokenRow[] }> = [];
  shown.forEach((r, i) => {
    const g = groups.at(-1);
    if (g && g.name === r.group) g.rows.push(r);
    else groups.push({ name: r.group, from: i, rows: [r] });
  });
  const headed = new Set(rows.map((r) => r.group)).size > 1;
  const activeId = shown.length ? optionId(at) : undefined;
  return createPortal(
    <div
      ref={box}
      className="menu token-picker"
      role="dialog"
      aria-label={`${label}: site styles`}
      // Until it is measured it is drawn unseen, never hidden, so its search can take the keys at once.
      style={{ position: 'fixed', left: pos?.left ?? 0, top: pos?.top ?? 0, opacity: pos ? undefined : 0 }}
      onKeyDown={(e) => {
        // Its keys stay in it: never the editor's shortcuts.
        e.stopPropagation();
        if (isImeComposing(e)) return;
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          close.current(true);
        }
      }}
    >
      <input
        ref={search}
        className="input sm token-picker-search"
        type="text"
        role="combobox"
        aria-label={`Search site styles for ${label.toLowerCase()}`}
        aria-expanded="true"
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        placeholder="Search site styles…"
        value={query}
        spellCheck={false}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={keys}
      />
      <div
        id={`${id}-list`}
        role="listbox"
        aria-label={`${label}: site styles`}
        className="token-picker-list"
        // A press on a row never takes focus from the search.
        onMouseDown={(e) => e.preventDefault()}
      >
        {shown.length === 0 ? (
          <div className="token-picker-empty" role="presentation">
            {rows.length ? 'No site style matches.' : 'The site has no styles this value takes.'}
          </div>
        ) : (
          groups.map((g) => (
            <div key={`${g.name}-${g.from}`} role="group" aria-labelledby={headed ? `${id}-g${g.from}` : undefined}>
              {headed && (
                <div id={`${id}-g${g.from}`} role="presentation" className="menu-label">
                  {GROUP_HEADINGS[g.name] ?? g.name}
                </div>
              )}
              {g.rows.map((r, j) => {
                const i = g.from + j;
                return (
                  <div
                    key={r.id}
                    id={optionId(i)}
                    role="option"
                    data-token={r.id}
                    aria-selected={r.id === current}
                    className={`menu-item token-picker-row${i === at ? ' focused' : ''}${r.id === current ? ' current' : ''}`}
                    onMouseMove={() => i !== at && setActive(i)}
                    onClick={() => onPick(r)}
                  >
                    <TokenSpecimen row={r} color={r.preview?.kind === 'color' ? paint?.(r.id) : undefined} />
                    <span className="grow ellipsis">{r.label}</span>
                    {r.detail && <span className="hint token-picker-value">{r.detail}</span>}
                    <span className="token-picker-check" aria-hidden="true">
                      {r.id === current && <Check />}
                    </span>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>,
    document.body
  );
}
