import './ColumnGridDialog.css';
import { useId, useState } from 'react';
import { Columns3 } from 'lucide-react';
import { setColumnGrid, setState, useStore } from '../store';
import { Field, Modal, SwitchRow } from '../components/ui';
import { readNumberDraft } from '../lib/number-draft';
import { COLUMN_GRID_DEFAULTS, COLUMN_GRID_LIMITS, type ColumnGridSettings } from '../lib/column-grid';
import { Badge, SafeButton } from './Dialogs';

type Sized = 'columns' | 'maxWidth' | 'margin' | 'gutter';

/** Each size's field, in the order the dialog shows them, with what an empty field follows. */
const SIZES: Array<{ key: Sized; label: string; unit?: string; empty: string }> = [
  { key: 'columns', label: 'Columns', empty: 'Empty: 12 at desktop widths, 8 at tablet widths and 4 at phone widths.' },
  { key: 'maxWidth', label: 'Max width', unit: 'px', empty: 'Empty: the widest the site’s content gets.' },
  { key: 'margin', label: 'Margin', unit: 'px', empty: 'Empty: the site’s space between the content and the window edge.' },
  { key: 'gutter', label: 'Gutter', unit: 'px', empty: 'Empty: the same as the site’s margin.' }
];

const draftOf = (s: ColumnGridSettings) => ({
  columns: s.columns === null ? '' : String(s.columns),
  maxWidth: s.maxWidth === null ? '' : String(s.maxWidth),
  margin: s.margin === null ? '' : String(s.margin),
  gutter: s.gutter === null ? '' : String(s.gutter),
  opacity: String(s.opacity)
});

/**
 * How the canvas's column grid is drawn (#4514), from Zoom's menu and the Command menu. Each size left empty follows
 * the site at the width the page is previewed at. Apply keeps the settings on this computer and shows the grid (outside
 * Component Studio, which draws none).
 */
export function ColumnGridDialog() {
  const saved = useStore((s) => s.columnGrid);
  const [draft, setDraft] = useState(() => draftOf(saved));
  const [color, setColor] = useState(saved.color);
  const [numbers, setNumbers] = useState(saved.numbers);
  const id = useId();
  const close = () => setState({ modal: null });
  const read = (key: Sized | 'opacity') => {
    const { min, max } = COLUMN_GRID_LIMITS[key];
    const r = readNumberDraft(draft[key], { min, max });
    // Every field keeps a whole number (a count, CSS pixels, a percent): a fraction is refused rather than rounded away.
    if ('value' in r && !Number.isInteger(r.value)) return { problem: `Use a whole number from ${min} to ${max}.` };
    // Opacity always has a value: an emptied field is refused rather than taken as none.
    if ('empty' in r && key === 'opacity') return { problem: `Type a number from ${min} to ${max}.` };
    return r;
  };
  const problems = Object.fromEntries((['columns', 'maxWidth', 'margin', 'gutter', 'opacity'] as const).map((k) => [k, read(k)])) as Record<
    Sized | 'opacity',
    ReturnType<typeof read>
  >;
  const problemOf = (key: Sized | 'opacity') => {
    const r = problems[key];
    return r && 'problem' in r ? r.problem : null;
  };
  const blocked = (['columns', 'maxWidth', 'margin', 'gutter', 'opacity'] as const).some((k) => problemOf(k) !== null);
  const valueOf = (key: Sized | 'opacity') => {
    const r = problems[key];
    return r && 'value' in r ? r.value : null;
  };
  const apply = () => {
    if (blocked) return;
    setColumnGrid({
      columns: valueOf('columns'),
      maxWidth: valueOf('maxWidth'),
      margin: valueOf('margin'),
      gutter: valueOf('gutter'),
      opacity: valueOf('opacity') ?? saved.opacity,
      color,
      numbers
    });
    // The grid set is shown, except in Component Studio, which draws none: it is left as it was there.
    setState({ modal: null, ...(useStore.getState().definitionMode?.studio ? {} : { columnGridShown: true }) });
  };
  const reset = () => {
    setDraft(draftOf(COLUMN_GRID_DEFAULTS));
    setColor(COLUMN_GRID_DEFAULTS.color);
    setNumbers(COLUMN_GRID_DEFAULTS.numbers);
  };
  // Enter in a number field applies; a held Enter (the one that opened the dialog, say) doesn't.
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.repeat && !e.nativeEvent.isComposing) apply();
  };
  return (
    <Modal
      title="Column grid"
      icon={<Badge icon={<Columns3 />} />}
      onClose={close}
      describedBy={`${id}-about`}
      footer={
        <>
          <button className="link-btn" onClick={reset}>
            Use the defaults
          </button>
          <span className="grow" />
          <SafeButton onClick={close}>Cancel</SafeButton>
          <button className="btn btn-primary" onClick={apply} disabled={blocked}>
            Apply
          </button>
        </>
      }
    >
      <p className="muted" id={`${id}-about`}>
        Drawn over the page in Edit to check what lines up. It is never part of the website.
      </p>
      <div className="column-grid-fields">
        {SIZES.map(({ key, label, unit, empty }) => (
          <Field key={key} label={label} hint={unit ? `In pixels. ${empty}` : empty} error={problemOf(key)}>
            <input
              className="input"
              inputMode="numeric"
              autoFocus={key === 'columns'}
              value={draft[key]}
              placeholder={key === 'columns' ? 'Auto' : 'From the site'}
              onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
              onKeyDown={onEnter}
            />
          </Field>
        ))}
        <Field label="Color">
          <input className="column-grid-color" type="color" value={color} onChange={(e) => setColor(e.target.value.toLowerCase())} />
        </Field>
        <Field label="Opacity" hint="In percent." error={problemOf('opacity')}>
          <input
            className="input"
            inputMode="numeric"
            value={draft.opacity}
            onChange={(e) => setDraft((d) => ({ ...d, opacity: e.target.value }))}
            onKeyDown={onEnter}
          />
        </Field>
      </div>
      <SwitchRow checked={numbers} onChange={setNumbers} label="Column numbers" hint="Number each column at the top of the page." />
    </Modal>
  );
}
