import './SharePopover.css';
import './ColumnGridPopover.css';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { getState, setColumnGrid, setState, useStore } from '../store';
import { quietFocus, Tooltip } from '../components/Tooltip';
import { Field, openMenus, Segmented, SwitchRow } from '../components/ui';
import { COLUMN_GRID_DEFAULTS, placeColumnGridPopover, readGridField, type ColumnGridSettings } from '../lib/column-grid';

type Sized = 'columns' | 'maxWidth' | 'margin' | 'gutter';
type Typed = Sized | 'opacity';

/** Each size's field, in the order the popover shows them, with what an empty field follows. */
const SIZES: Array<{ key: Sized; label: string; unit?: string; empty: string }> = [
  {
    key: 'columns',
    label: 'Columns',
    empty: 'Empty: the site’s own count, from Site styles › Layout, with at most 8 at tablet widths and 4 at phone widths.'
  },
  { key: 'maxWidth', label: 'Max width', unit: 'px', empty: 'Empty: the widest the site’s content gets.' },
  { key: 'margin', label: 'Margin', unit: 'px', empty: 'Empty: the site’s space between the content and the window edge.' },
  { key: 'gutter', label: 'Gutter', unit: 'px', empty: 'Empty: the site’s space between columns, from Site styles › Layout.' }
];

/** The quick column counts (#4895): the site's own count for the width, or one of the common grids. */
export const COLUMN_PRESETS = ['site', '12', '8', '6', '4'] as const;
type Preset = (typeof COLUMN_PRESETS)[number];
const presetOf = (columns: number | null): Preset | null =>
  columns === null ? 'site' : (COLUMN_PRESETS as readonly string[]).includes(String(columns)) ? (String(columns) as Preset) : null;

const draftOf = (s: ColumnGridSettings): Record<Typed, string> => ({
  columns: s.columns === null ? '' : String(s.columns),
  maxWidth: s.maxWidth === null ? '' : String(s.maxWidth),
  margin: s.margin === null ? '' : String(s.margin),
  gutter: s.gutter === null ? '' : String(s.gutter),
  opacity: String(s.opacity)
});

/** Whether a press or focus at this element belongs to the popover's own triggers (the toolbar's grid controls). */
const onTrigger = (t: EventTarget | null) => t instanceof Element && !!t.closest('[data-column-grid-trigger]');

/** Where the popover hangs from: the toolbar's grid controls, or Zoom's trigger when the bar has no room for them. */
function anchorOf(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>('.toolbar .column-grid-split') ??
    document.querySelector<HTMLElement>('.toolbar .zoom-btn') ??
    document.querySelector<HTMLElement>('.toolbar')
  );
}

/** Puts the popover away, with focus back on the control it hangs from when `back`. */
function close(back: boolean) {
  setState({ columnGridOpen: false });
  if (!back) return;
  requestAnimationFrame(() => {
    // The chevron that opens it, not the toggle beside it, so a key pressed next can't change the grid unasked.
    const to =
      document.querySelector<HTMLElement>('.toolbar .column-grid-more') ?? document.querySelector<HTMLElement>('.toolbar .zoom-btn');
    if (to?.isConnected) quietFocus(to);
  });
}

/** The grid is shown as its look changes, so each change is seen as it is made; Component Studio draws none. */
function showGrid() {
  const s = getState();
  if (!s.columnGridShown && !s.definitionMode?.studio) setState({ columnGridShown: true });
}

/**
 * The canvas's column grid settings (#4895), a popover under the toolbar rather than a dialog over the page: every
 * change is drawn as it is made, and kept on this computer. A field's text that sets nothing (a fraction, a number out
 * of range) says why beside it and leaves the grid as it was. Opened from the grid's chevron, a right-click on its
 * toggle or on the column numbers, Zoom's menu and the Command Menu.
 */
export function ColumnGridPopover() {
  const saved = useStore((s) => s.columnGrid);
  const [draft, setDraft] = useState(() => draftOf(saved));
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const id = useId();
  // A setting changed from elsewhere (the Command Menu's snap, another window's storage) shows here, except in a field
  // whose text sets nothing yet, which keeps what is being typed.
  useEffect(() => {
    setDraft((d) => {
      const next = { ...d };
      for (const key of Object.keys(d) as Typed[]) {
        const r = readGridField(key, d[key]);
        if ('value' in r && r.value !== saved[key]) next[key] = draftOf(saved)[key];
      }
      return next;
    });
  }, [saved]);
  // The editor's own shortcuts stay out of the way while it is open, as for a menu; focus starts on its first control.
  useEffect(() => {
    openMenus.count++;
    const first = box.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"], button, input');
    if (first) quietFocus(first, { preventScroll: true });
    return () => void openMenus.count--;
  }, []);
  // A press anywhere else puts it away and goes where it was meant to; the grid's chevron toggles it itself.
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target instanceof Node ? e.target : null;
      if (!t || box.current?.contains(t) || onTrigger(t)) return;
      close(false);
    };
    // A press in the preview frame never reaches this document: focus going into it puts the popover away too. The
    // colour chooser takes the window's focus while the swatch keeps the document's, and leaves it open.
    let timer = 0;
    const intoFrame = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => document.activeElement instanceof HTMLIFrameElement && close(false));
    };
    // Escape puts it away wherever focus is: in it, or on the grid's controls in the toolbar, which leave it open. A
    // tooltip open on one of them takes the first Escape itself (components/Tooltip.tsx), as everywhere in the editor.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target instanceof Node ? e.target : null;
      if (t && !box.current?.contains(t) && !onTrigger(t)) return;
      e.preventDefault();
      e.stopPropagation();
      close(true);
    };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', escape);
    window.addEventListener('blur', intoFrame);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('blur', intoFrame);
    };
  }, []);
  // Under its anchor, clear of the canvas's middle, placed again as the window or the toolbar changes.
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      const a = anchorOf()?.getBoundingClientRect();
      if (!el || !a) return;
      const c = document.querySelector('.canvas')?.getBoundingClientRect();
      const next = placeColumnGridPopover(a, el.offsetWidth, window.innerWidth, c && c.width > 0 ? c : null);
      setPos((p) => (p && p.left === next.left && p.top === next.top ? p : next));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  });

  const problems = Object.fromEntries((Object.keys(draft) as Typed[]).map((k) => [k, readGridField(k, draft[k])])) as Record<
    Typed,
    ReturnType<typeof readGridField>
  >;
  const problemOf = (key: Typed) => {
    const r = problems[key];
    return 'problem' in r ? r.problem : null;
  };
  const type = (key: Typed, text: string) => {
    setDraft((d) => ({ ...d, [key]: text }));
    const r = readGridField(key, text);
    if (!('value' in r)) return;
    if (key === 'opacity') {
      if (r.value !== null) setColumnGrid({ opacity: r.value });
    } else setColumnGrid({ [key]: r.value });
    showGrid();
  };
  const choosePreset = (p: Preset) => {
    const columns = p === 'site' ? null : Number(p);
    setDraft((d) => ({ ...d, columns: columns === null ? '' : String(columns) }));
    setColumnGrid({ columns });
    showGrid();
  };
  const reset = () => {
    setDraft(draftOf(COLUMN_GRID_DEFAULTS));
    setColumnGrid(COLUMN_GRID_DEFAULTS);
    showGrid();
  };
  // The count chosen, as its preset when it is one; a count typed into Columns that is none of them chooses none.
  const preset = 'problem' in problems.columns ? null : presetOf(saved.columns);

  return createPortal(
    <div
      ref={box}
      id={id}
      className="share-popover column-grid-popover"
      role="dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-about`}
      data-testid="column-grid-popover"
      tabIndex={-1}
      style={pos ?? { right: 8, top: 52, opacity: 0 }}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        // Tabbing or clicking away into the editor puts it away, so the editor's shortcuts work again; the grid's own
        // controls in the toolbar are part of it.
        if (!to || e.currentTarget.contains(to) || onTrigger(to)) return;
        close(false);
      }}
    >
      <div className="share-head">
        <h2 id={`${id}-title`}>Column grid</h2>
        <Tooltip label="Close">
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => close(true)}>
            <X />
          </button>
        </Tooltip>
      </div>
      <p className="muted column-grid-about" id={`${id}-about`}>
        Drawn over the page in Edit to check what lines up. It is never part of the website.
      </p>
      <Segmented
        full
        label="Column count"
        value={preset}
        onChange={choosePreset}
        options={COLUMN_PRESETS.map((p) => ({
          value: p,
          label: p === 'site' ? 'Site default' : p
        }))}
      />
      <div className="column-grid-fields">
        {SIZES.map(({ key, label, unit, empty }) => (
          <Field key={key} label={label} hint={unit ? `In pixels. ${empty}` : empty} error={problemOf(key)}>
            <input
              className="input"
              inputMode="numeric"
              value={draft[key]}
              placeholder="From the site"
              onChange={(e) => type(key, e.target.value)}
            />
          </Field>
        ))}
        <Field label="Color">
          <input
            className="column-grid-color"
            type="color"
            value={saved.color}
            onChange={(e) => {
              setColumnGrid({ color: e.target.value.toLowerCase() });
              showGrid();
            }}
          />
        </Field>
        <Field label="Opacity" hint="In percent." error={problemOf('opacity')}>
          <input className="input" inputMode="numeric" value={draft.opacity} onChange={(e) => type('opacity', e.target.value)} />
        </Field>
      </div>
      <SwitchRow
        checked={saved.numbers}
        onChange={(numbers) => {
          setColumnGrid({ numbers });
          showGrid();
        }}
        label="Column numbers"
        hint="Number each column at the top of the page. Right-click a number for these settings."
      />
      <SwitchRow
        checked={saved.snap}
        onChange={(snap) => setColumnGrid({ snap })}
        label="Snap to grid"
        hint="Kept with the grid, for the page’s resize and split handles to snap to its columns."
      />
      <div className="column-grid-foot">
        <button type="button" className="link-btn" onClick={reset}>
          Use the defaults
        </button>
      </div>
    </div>,
    document.body
  );
}
