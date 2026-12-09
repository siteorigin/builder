import './SharePopover.css';
import './ColumnGridPopover.css';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, X } from 'lucide-react';
import { toHex6 } from '@shared/color';
import { getState, setColumnGrid, setState, useStore } from '../store';
import { quietFocus, Tooltip } from '../components/Tooltip';
import { ColorPick } from '../components/ColorPick';
import { InfoTip, openMenus, Segmented, SwitchRow } from '../components/ui';
import { resolveCssColor } from '../lib/color';
import {
  COLUMN_GRID_DEFAULTS,
  columnGridLayout,
  placeColumnGridPopover,
  readGridColor,
  readGridField,
  siteGridValues,
  type ColumnGridSettings
} from '../lib/column-grid';

type Sized = 'columns' | 'maxWidth' | 'margin' | 'gutter';
type Typed = Sized | 'opacity' | 'color';

/** The sizes, three to a row under the column count, each in pixels. */
const SIZES: Array<{ key: Exclude<Sized, 'columns'>; label: string }> = [
  { key: 'maxWidth', label: 'Max width' },
  { key: 'margin', label: 'Margin' },
  { key: 'gutter', label: 'Gutter' }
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
  opacity: String(s.opacity),
  color: s.color.slice(1).toUpperCase()
});

/** What a field's text sets: the colour's as a hex colour, every other's as a number. */
const readDraft = (key: Typed, text: string) => (key === 'color' ? readGridColor(text) : readGridField(key, text));

const sameSettings = (a: ColumnGridSettings, b: ColumnGridSettings) =>
  (Object.keys(a) as Array<keyof ColumnGridSettings>).every((k) => a[k] === b[k]);

/** Whether a press or focus at this element belongs to the popover's own triggers (the toolbar's grid controls). */
const onTrigger = (t: EventTarget | null) => t instanceof Element && !!t.closest('[data-column-grid-trigger]');
/** Whether it is in the colour picker the swatch opens or an explanation an info button opens: both hang from this
 *  popover as parts of it, so a press or focus there leaves it open. */
const inPicker = (t: EventTarget | null) => t instanceof Element && !!t.closest('.color-pop, .info-bubble');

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

/** A number field with its unit inside it, after the number (the toolbar's width field and the picker's opacity). */
function UnitInput({
  id,
  value,
  unit,
  placeholder,
  invalid,
  describedBy,
  onChange
}: {
  id: string;
  value: string;
  unit?: string;
  placeholder?: string;
  invalid: boolean;
  describedBy?: string;
  onChange: (text: string) => void;
}) {
  return (
    // An empty field that has no number to show in it (the site's, before the page has measured it) says so in words,
    // with no unit after them.
    <span
      className={unit && (value || /^\d/.test(placeholder ?? '')) ? `unit-field${unit.length === 1 ? ' short' : ''}` : 'unit-field no-unit'}
    >
      <input
        id={id}
        className="input"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.value)}
      />
      {unit && (value || /^\d/.test(placeholder ?? '')) && (
        <span className="unit" aria-hidden="true">
          {unit}
        </span>
      )}
    </span>
  );
}

/**
 * The canvas's column grid settings (#4895), a popover under the toolbar rather than a dialog over the page: every
 * change is drawn as it is made, and kept on this computer. Laid out as a design tool's grid settings are: the column
 * count (a preset, or typed), the sizes three to a row with their units in them, the colour with its opacity, then the
 * two switches. An empty count or size follows the site, and shows the site's own value in it while the grid is drawn,
 * so what is the author's and what is the site's reads from the ink. A field's text that sets nothing (a fraction, a
 * number out of range) says why under its row and leaves the grid as it was. Opened from the grid's chevron, a
 * right-click on its toggle or on the column numbers, Zoom's menu and the Command Menu.
 */
export function ColumnGridPopover() {
  const saved = useStore((s) => s.columnGrid);
  const measured = useStore((s) => s.columnGridSite);
  const site = siteGridValues(measured);
  const [draft, setDraft] = useState(() => draftOf(saved));
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const id = useId();
  // A setting changed from elsewhere (the Command Menu's snap, another window's storage, the colour picker) shows here,
  // except in a field whose text sets nothing yet, which keeps what is being typed.
  useEffect(() => {
    setDraft((d) => {
      const next = { ...d };
      const now = draftOf(saved);
      for (const key of Object.keys(d) as Typed[]) {
        const r = readDraft(key, d[key]);
        if ('value' in r && r.value !== saved[key]) next[key] = now[key];
      }
      return next;
    });
  }, [saved]);
  // The editor's own shortcuts stay out of the way while it is open, as for a menu. Focus starts on the column count:
  // the chosen preset, or the count typed in when it is none of them, so an arrow key never replaces it unasked.
  useEffect(() => {
    openMenus.count++;
    const first =
      box.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
      box.current?.querySelector<HTMLElement>('.column-grid-count input');
    if (first) quietFocus(first, { preventScroll: true });
    return () => void openMenus.count--;
  }, []);
  // A press anywhere else puts it away and goes where it was meant to; the grid's chevron toggles it itself.
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target instanceof Node ? e.target : null;
      if (!t || box.current?.contains(t) || onTrigger(t) || inPicker(t)) return;
      close(false);
    };
    // A press in the preview frame never reaches this document: focus going into it puts the popover away too.
    let timer = 0;
    const intoFrame = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => document.activeElement instanceof HTMLIFrameElement && close(false));
    };
    // Escape puts it away wherever focus is: in it, or on the grid's controls in the toolbar, which leave it open. A
    // tooltip open on one of them takes the first Escape itself (components/Tooltip.tsx), as everywhere in the editor,
    // and so does the colour picker, which closes back to its swatch.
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
  // Under its anchor, clear of the page when there is room beside it, placed again as the window or the toolbar changes.
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      const a = anchorOf()?.getBoundingClientRect();
      if (!el || !a) return;
      const c = document.querySelector('.canvas')?.getBoundingClientRect();
      const p = document.querySelector('.frame-box')?.getBoundingClientRect();
      const next = placeColumnGridPopover(a, el.offsetWidth, window.innerWidth, c && c.width > 0 ? c : null, p && p.width > 0 ? p : null);
      setPos((q) => (q && q.left === next.left && q.top === next.top ? q : next));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  });

  const results = Object.fromEntries((Object.keys(draft) as Typed[]).map((k) => [k, readDraft(k, draft[k])])) as Record<
    Typed,
    ReturnType<typeof readDraft>
  >;
  const problemOf = (key: Typed) => {
    const r = results[key];
    return 'problem' in r ? r.problem : null;
  };
  const type = (key: Typed, text: string) => {
    setDraft((d) => ({ ...d, [key]: text }));
    const r = readDraft(key, text);
    if (!('value' in r)) return;
    if (key === 'opacity') {
      if (r.value !== null) setColumnGrid({ opacity: r.value as number });
    } else if (key === 'color') {
      if (r.value !== null) setColumnGrid({ color: r.value as string });
    } else setColumnGrid({ [key]: r.value });
    showGrid();
  };
  const choosePreset = (p: Preset) => {
    const columns = p === 'site' ? null : Number(p);
    setDraft((d) => ({ ...d, columns: columns === null ? '' : String(columns) }));
    setColumnGrid({ columns });
    showGrid();
  };
  // The picker chooses the colour alone (it is opaque): the Opacity field beside it is the one control for opacity.
  const pick = (css: string) => {
    const c = resolveCssColor(css);
    if (!c) return false;
    const color = toHex6({ ...c, a: 1 }).toLowerCase();
    setDraft((d) => ({ ...d, color: color.slice(1).toUpperCase() }));
    setColumnGrid({ color });
    showGrid();
    return true;
  };
  const anyProblem = (Object.keys(results) as Typed[]).some((k) => problemOf(k));
  const atDefaults = sameSettings(saved, COLUMN_GRID_DEFAULTS) && !anyProblem;
  // Back to the defaults, as they are: the grid stays shown or hidden as it was. The button is then unavailable, so
  // focus goes to the first control it reset, the chosen Site preset, rather than being dropped.
  const reset = () => {
    setDraft(draftOf(COLUMN_GRID_DEFAULTS));
    setColumnGrid(COLUMN_GRID_DEFAULTS);
    requestAnimationFrame(() => {
      const to = box.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
      if (to) quietFocus(to, { preventScroll: true });
    });
  };
  // The count drawn, as its preset when it is one; a count typed in that is none of them chooses none. A refused count
  // leaves the drawn one chosen, as it leaves the grid.
  const preset = presetOf(saved.columns);
  const gridShown = useStore((s) => s.columnGridShown);
  // Each refusal is its own sentence on its row's line, naming its field, and describes that field alone.
  const named = (key: Typed, label: string) => {
    const p = problemOf(key);
    return p ? { key, text: `${label}: ${p.charAt(0).toLowerCase()}${p.slice(1)}` } : null;
  };
  const sizeProblems = SIZES.map(({ key, label }) => named(key, label)).filter((p) => !!p);
  const lookProblems = [named('color', 'Color'), named('opacity', 'Opacity')].filter((p) => !!p);
  const errorId = (key: Typed) => `${id}-${key}-error`;
  const describe = (key: Typed, otherwise?: string) => (problemOf(key) ? errorId(key) : otherwise);
  // Valid sizes that leave the columns no room at the width the page is previewed at (margins wider than half of it):
  // nothing is drawn, so the popover says why.
  const noRoom = !!measured && measured.width > 0 && !columnGridLayout(measured.width, saved, measured);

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
        // controls in the toolbar and the colour picker are part of it.
        if (!to || e.currentTarget.contains(to) || onTrigger(to) || inPicker(to)) return;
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
      <p className="column-grid-about" id={`${id}-about`}>
        Shown in Edit only, never on the website.
      </p>

      <div className="column-grid-section">
        <div className="field">
          <div className="column-grid-count-head">
            <div className="field-head">
              <div className="field-label" id={`${id}-columns-label`}>
                Columns
              </div>
              <InfoTip label="Columns">
                Site uses the site’s own count, from Site styles › Layout, with at most 8 at tablet widths and 4 at phone widths.
              </InfoTip>
            </div>
            <label htmlFor={`${id}-columns`}>Count</label>
          </div>
          <div className="column-grid-count">
            <Segmented
              full
              ringed
              labelledBy={`${id}-columns-label`}
              value={preset}
              onChange={choosePreset}
              options={COLUMN_PRESETS.map((p) => ({
                value: p,
                label: p === 'site' ? 'Site' : p,
                tip: p === 'site' ? 'The site’s own count at this width' : undefined
              }))}
            />
            <UnitInput
              id={`${id}-columns`}
              value={draft.columns}
              placeholder={site ? String(site.columns) : 'Site'}
              invalid={!!problemOf('columns')}
              describedBy={describe('columns', `${id}-sizes-note`)}
              onChange={(t) => type('columns', t)}
            />
          </div>
          {problemOf('columns') && (
            <div className="field-error" id={errorId('columns')}>
              {problemOf('columns')}
            </div>
          )}
        </div>

        <div className="column-grid-row">
          {SIZES.map(({ key, label }) => (
            <div className="field" key={key}>
              <label htmlFor={`${id}-${key}`}>{label}</label>
              <UnitInput
                id={`${id}-${key}`}
                unit="px"
                value={draft[key]}
                placeholder={site ? String(site[key]) : 'Site'}
                invalid={!!problemOf(key)}
                describedBy={describe(key, `${id}-sizes-note`)}
                onChange={(t) => type(key, t)}
              />
            </div>
          ))}
        </div>
        {sizeProblems.map((p) => (
          <div className="field-error" key={p.key} id={errorId(p.key)}>
            {p.text}
          </div>
        ))}
        <div className="field-hint" id={`${id}-sizes-note`}>
          {noRoom && <span className="field-warning">No room for columns at {Math.round(measured!.width)} px with these sizes.</span>}
          Empty fields follow Site styles › Layout.
        </div>
      </div>

      <div className="column-grid-section">
        <div className="column-grid-row">
          <div className="field column-grid-color">
            <label htmlFor={`${id}-color`}>Color</label>
            <span className="column-grid-color-row">
              <ColorPick value={saved.color} onPick={pick} label="Grid color" opaque />
              <span className="unit-field hex">
                <span className="unit lead" aria-hidden="true">
                  #
                </span>
                <input
                  id={`${id}-color`}
                  className="input mono"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={7}
                  value={draft.color}
                  aria-invalid={!!problemOf('color') || undefined}
                  aria-describedby={describe('color')}
                  onChange={(e) => type('color', e.target.value)}
                />
              </span>
            </span>
          </div>
          <div className="field">
            <label htmlFor={`${id}-opacity`}>Opacity</label>
            <UnitInput
              id={`${id}-opacity`}
              unit="%"
              value={draft.opacity}
              invalid={!!problemOf('opacity')}
              describedBy={describe('opacity')}
              onChange={(t) => type('opacity', t)}
            />
          </div>
        </div>
        {lookProblems.map((p) => (
          <div className="field-error" key={p.key} id={errorId(p.key)}>
            {p.text}
          </div>
        ))}
      </div>

      <div className="column-grid-section column-grid-switches">
        <SwitchRow
          checked={saved.numbers}
          onChange={(numbers) => {
            setColumnGrid({ numbers });
            showGrid();
          }}
          label="Column numbers"
          hint="Numbered at the top of the page."
          info="Right-click a number to open these settings."
        />
        <SwitchRow
          checked={saved.snap}
          onChange={(snap) => setColumnGrid({ snap })}
          label="Snap to grid"
          hint={gridShown ? 'Handles snap to the columns.' : 'Snaps while the grid is shown.'}
          info="The page’s width and the column handles of a Grid or Section snap to the columns while the grid shows."
        />
      </div>

      <div className="column-grid-foot">
        <button type="button" className="btn btn-ghost btn-sm" disabled={atDefaults} onClick={reset}>
          <RotateCcw aria-hidden="true" />
          Reset to defaults
        </button>
      </div>
    </div>,
    document.body
  );
}
