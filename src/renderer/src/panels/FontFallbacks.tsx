import './FontFallbacks.css';
import { useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, GripVertical, X } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import {
  MAX_FONT_STACK,
  fontStackEntries,
  fontStackEntry,
  joinFontStack,
  projectFontFamilies,
  stackEntryKey,
  stackEntryName,
  webFamilyEntry
} from '@shared/fonts';
import { installedFonts } from '@catalogue/fonts';
import { DisclosureMark } from '../components/Disclosure';
import { Tooltip } from '../components/Tooltip';
import { usePreviewStack, useThemeFontAliases } from '../lib/editor-fonts';

/** Generic families: a kind of face each device fills with its own font. */
const GENERIC_FAMILIES: ReadonlyArray<{ entry: string; label: string }> = [
  { entry: 'system-ui', label: "The device's interface font" },
  { entry: 'sans-serif', label: 'Any sans-serif' },
  { entry: 'serif', label: 'Any serif' },
  { entry: 'monospace', label: 'Any monospace' },
  { entry: 'ui-sans-serif', label: "The device's sans-serif" },
  { entry: 'ui-serif', label: "The device's serif" },
  { entry: 'ui-monospace', label: "The device's monospace" },
  { entry: 'ui-rounded', label: "The device's rounded font" },
  { entry: 'cursive', label: 'Any handwriting font' },
  { entry: 'emoji', label: 'Emoji' },
  { entry: 'math', label: 'Mathematics' }
];

/**
 * Fonts that come with common systems, the ones for other scripts among them, so a site set in a Latin font can name
 * the face its Japanese, Chinese, Korean, Arabic or Hebrew text is drawn in on each system.
 */
const SYSTEM_FAMILIES: readonly string[] = [
  '-apple-system',
  'BlinkMacSystemFont',
  'Segoe UI',
  'Roboto',
  'Helvetica Neue',
  'Helvetica',
  'Arial',
  'Verdana',
  'Tahoma',
  'Trebuchet MS',
  'Georgia',
  'Times New Roman',
  'Palatino',
  'SF Mono',
  'Menlo',
  'Consolas',
  'Courier New',
  'Noto Sans',
  'Noto Serif',
  'Hiragino Sans',
  'Hiragino Kaku Gothic ProN',
  'Yu Gothic',
  'Meiryo',
  'Noto Sans JP',
  'PingFang SC',
  'PingFang TC',
  'Microsoft YaHei',
  'Noto Sans SC',
  'Apple SD Gothic Neo',
  'Malgun Gothic',
  'Noto Sans KR',
  'Geeza Pro',
  'Noto Sans Arabic',
  'Arial Hebrew',
  'Noto Sans Hebrew',
  'Noto Sans Devanagari',
  'Noto Sans Thai',
  'Apple Color Emoji',
  'Segoe UI Emoji'
];

/** An entry as the list names it: a generic family by what it is, every other by its name. */
const entryLabel = (entry: string) => GENERIC_FAMILIES.find((g) => g.entry === entry.trim())?.label ?? stackEntryName(entry);

/**
 * A font style's fallbacks (#4528): the families after its font, in the order the browser tries them while the font
 * loads and for any character it lacks. Each is drawn in itself, and moved by dragging, by its buttons, or by
 * Alt+Up and Alt+Down; families are added from generic families, system fonts, the project's own and the theme's.
 * The font itself is chosen above, so it is never in the list.
 */
export function FontFallbacks({
  state,
  stack,
  label,
  onChange
}: {
  state: ProjectState;
  /** The style's stack, a followed font already resolved. */
  stack: string;
  /** The style's name ("Body"), for the controls' names. */
  label: string;
  onChange: (stack: string) => unknown;
}) {
  const id = useId();
  const entries = fontStackEntries(stack);
  const [primary, ...saved] = entries;
  // The order as the author last left it, until the saved stack catches up: a second move starts from the first.
  // Cleared once its save is answered, so an Undo, a refusal or a change from elsewhere shows the stack as saved.
  const [draft, setDraft] = useState<{ from: string; fallbacks: string[] } | null>(null);
  const fallbacks = draft && draft.from === stack ? draft.fallbacks : saved;
  const rootRef = useRef<HTMLDetailsElement>(null);
  /** The control to focus once the list shows a change: a row's button by its entry, or the add menu. */
  const refocus = useRef<{ key: string; control: string } | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const shown = usePreviewStack();
  const theme = installedFonts(state);
  const themeFamily = (entry: string) => theme.find((f) => stackEntryKey(`'${f.family}'`) === stackEntryKey(entry));
  const themeAlias = useThemeFontAliases(fallbacks.flatMap((e) => themeFamily(e)?.family ?? []));

  useEffect(() => {
    const want = refocus.current;
    const root = rootRef.current;
    if (!want || !root) return;
    refocus.current = null;
    const row = [...root.querySelectorAll<HTMLElement>('[data-entry]')].find((r) => r.dataset.entry === want.key);
    (row?.querySelector<HTMLElement>(want.control) ?? root.querySelector<HTMLElement>('[data-fallback-add]'))?.focus();
  });

  // A stack CSS reads as a whole (a variable, or `inherit`) is not a list of families.
  if (!primary || /[()]/.test(stack) || /^inherit$/i.test(primary)) return null;

  const save = (next: string[]) => {
    const mine = { from: stack, fallbacks: next };
    setDraft(mine);
    void Promise.resolve(onChange(joinFontStack([primary, ...next])))
      .catch(() => undefined)
      .finally(() => setDraft((d) => (d === mine ? null : d)));
  };
  const move = (from: number, to: number, control?: string) => {
    if (to < 0 || to >= fallbacks.length || from === to) return;
    const next = [...fallbacks];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    if (control) refocus.current = { key: stackEntryKey(moved), control };
    save(next);
  };
  const remove = (i: number) => {
    // A theme font goes with the plain name its stack names beside it ('Inter Variable', 'Inter'): saved alone, that
    // name would bring the theme font back in front of itself (resolveFontStack). A project font of that name is a
    // font of its own, which the resolver leaves alone, so it stays.
    const t = themeFamily(fallbacks[i]);
    const ownName =
      t && projectFontFamilies(state).some((f) => stackEntryKey(webFamilyEntry(f.family)) === stackEntryKey(webFamilyEntry(t.name)));
    const plain = t && !ownName && stackEntryKey(webFamilyEntry(t.name));
    const next = fallbacks.filter((e, j) => j !== i && !(plain && stackEntryKey(e) === plain));
    // Focus goes to the row that takes its place, else the one before, else the add menu.
    const after = next[i] ?? next[i - 1];
    refocus.current = after ? { key: stackEntryKey(after), control: '[data-remove]' } : { key: '', control: '[data-fallback-add]' };
    save(next);
  };

  const inStack = new Set([primary, ...fallbacks].map(stackEntryKey));
  const length = joinFontStack([primary, ...fallbacks]).length;
  const fits = (entry: string) => length + 2 + entry.length <= MAX_FONT_STACK;
  const offer = (entry: string) => !inStack.has(stackEntryKey(entry));
  const generic = GENERIC_FAMILIES.filter((g) => offer(g.entry));
  const own = projectFontFamilies(state)
    .map((f) => ({ entry: webFamilyEntry(f.family), label: f.family }))
    .filter((f) => offer(f.entry));
  const themes = theme.map((f) => ({ entry: webFamilyEntry(f.family), label: f.name })).filter((f) => offer(f.entry));
  const system = SYSTEM_FAMILIES.map((name) => ({ entry: fontStackEntry(name), label: name })).filter((f) => offer(f.entry));
  const offered = [...generic, ...own, ...themes, ...system];
  const anyFits = offered.some((f) => fits(f.entry));

  /** The family an entry is drawn in: the project's own file, the theme's once its face is here, else the system's. */
  const face = (entry: string) => {
    const t = themeFamily(entry);
    const alias = t && themeAlias(t.family);
    return alias ? `${alias}, ${entry}` : shown(entry);
  };
  const onKey = (e: KeyboardEvent<HTMLLIElement>, i: number) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const control = (e.target as HTMLElement).dataset.move ? `[data-move="${(e.target as HTMLElement).dataset.move}"]` : '[data-handle]';
    move(i, i + (e.key === 'ArrowUp' ? -1 : 1), control);
  };
  const drop = (e: DragEvent, to: number) => {
    // Only a fallback's own move is this list's to take: a folder from the desktop goes to the window (#4563).
    if (dragging === null) return;
    e.preventDefault();
    const from = dragging;
    setDragging(null);
    setOver(null);
    if (from !== null) move(from, from < to ? to - 1 : to, '[data-handle]');
  };
  const names = fallbacks.map(entryLabel);

  return (
    <details className="font-fallbacks" ref={rootRef}>
      <summary>
        <DisclosureMark />
        <span className="font-fallbacks-title">Fallbacks</span>
        <span className="font-fallbacks-summary muted">{names.length ? names.join(', ') : 'None'}</span>
      </summary>
      <p className="font-fallbacks-note muted" id={`${id}-note`}>
        Tried in this order while {stackEntryName(primary)} loads, and for any character it does not have. Alt+Up and Alt+Down move the
        focused family.
      </p>
      {fallbacks.length > 0 && (
        <ol
          className="font-fallbacks-list"
          aria-label={`${label} fallbacks`}
          aria-describedby={`${id}-note`}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
          }}
        >
          {fallbacks.map((entry, i) => {
            const key = stackEntryKey(entry);
            const name = entryLabel(entry);
            return (
              <li
                key={`${key}-${i}`}
                data-entry={key}
                className={`font-fallback${dragging === i ? ' is-dragging' : ''}${over === i ? ' is-over' : ''}`}
                onKeyDown={(e) => onKey(e, i)}
                onDragOver={(e) => {
                  if (dragging === null) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setOver(i);
                }}
                onDrop={(e) => drop(e, i)}
              >
                <Tooltip label="Drag to reorder" state="Or Alt+Up and Alt+Down">
                  <button
                    type="button"
                    className="icon-btn sm font-fallback-handle"
                    data-handle
                    draggable
                    aria-label={`${name}, ${i + 1} of ${fallbacks.length}`}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', entry);
                      setDragging(i);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                  >
                    <GripVertical aria-hidden="true" />
                  </button>
                </Tooltip>
                <span className="font-fallback-sample" style={{ fontFamily: face(entry) }} aria-hidden="true">
                  Aa
                </span>
                <span className="font-fallback-name" style={{ fontFamily: face(entry) }}>
                  {name}
                </span>
                <Tooltip label={i === 0 ? 'Already first' : 'Move up'}>
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label={`Move ${name} up`}
                    aria-disabled={i === 0 || undefined}
                    data-move="up"
                    onClick={() => move(i, i - 1, '[data-move="up"]')}
                  >
                    <ArrowUp aria-hidden="true" />
                  </button>
                </Tooltip>
                <Tooltip label={i === fallbacks.length - 1 ? 'Already last' : 'Move down'}>
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label={`Move ${name} down`}
                    aria-disabled={i === fallbacks.length - 1 || undefined}
                    data-move="down"
                    onClick={() => move(i, i + 1, '[data-move="down"]')}
                  >
                    <ArrowDown aria-hidden="true" />
                  </button>
                </Tooltip>
                <Tooltip label="Remove">
                  <button type="button" className="icon-btn sm" aria-label={`Remove ${name}`} data-remove onClick={() => remove(i)}>
                    <X aria-hidden="true" />
                  </button>
                </Tooltip>
              </li>
            );
          })}
          {dragging !== null && (
            <li
              className={`font-fallback-end${over === fallbacks.length ? ' is-over' : ''}`}
              aria-hidden="true"
              onDragOver={(e) => {
                e.preventDefault();
                setOver(fallbacks.length);
              }}
              onDrop={(e) => drop(e, fallbacks.length)}
            />
          )}
        </ol>
      )}
      <select
        className="select sm"
        aria-label={`Add a fallback to ${label}`}
        data-fallback-add
        value=""
        disabled={!anyFits}
        onChange={(e) => {
          const entry = e.target.value;
          if (!entry) return;
          // With no room left the menu is disabled, so focus goes to the family just added.
          const after = joinFontStack([primary, ...fallbacks, entry]).length;
          const full = !offered.some((f) => f.entry !== entry && after + 2 + f.entry.length <= MAX_FONT_STACK);
          refocus.current = full ? { key: stackEntryKey(entry), control: '[data-remove]' } : { key: '', control: '[data-fallback-add]' };
          save([...fallbacks, entry]);
        }}
      >
        <option value="">{anyFits ? 'Add a fallback…' : 'No room for another fallback'}</option>
        {generic.length > 0 && (
          <optgroup label="Generic families">
            {generic.map((g) => (
              <option key={g.entry} value={g.entry} disabled={!fits(g.entry)}>
                {g.label} ({g.entry})
              </option>
            ))}
          </optgroup>
        )}
        {own.length > 0 && (
          <optgroup label="Imported fonts">
            {own.map((f) => (
              <option key={f.entry} value={f.entry} disabled={!fits(f.entry)}>
                {f.label}
              </option>
            ))}
          </optgroup>
        )}
        {themes.length > 0 && (
          <optgroup label="Built-in fonts">
            {themes.map((f) => (
              <option key={f.entry} value={f.entry} disabled={!fits(f.entry)}>
                {f.label}
              </option>
            ))}
          </optgroup>
        )}
        {system.length > 0 && (
          <optgroup label="System fonts (where the device has them)">
            {system.map((f) => (
              <option key={f.entry} value={f.entry} disabled={!fits(f.entry)}>
                {f.label}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </details>
  );
}
