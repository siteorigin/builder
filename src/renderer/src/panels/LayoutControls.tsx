/**
 * The Layout tab of a code component's editor (#6333): the layout controls the component declares, each a number its
 * stylesheet reads that every placement sets on its own, in the Inspector or by dragging a handle on the canvas. Each is
 * added, changed and taken away here, saved on its own against the saved code; what placements set is named before any of
 * it is lost. A theme's component declares its controls in its release, so it has no such tab.
 */
import './LayoutControls.css';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Info, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import type { ComponentDefinition, PartVariable } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { controlLoss, lossWords } from '@engine/layout-controls';
import { applyOps, claimRefusals, confirmDialog, getState } from '../store';
import { Field } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import {
  GROWS,
  codeStart,
  controlDraft,
  controlId,
  controlOperation,
  controlProblems,
  declaredControls,
  handleWords,
  newControl,
  partLabel,
  unusedProperties,
  valueWords,
  type ControlDraft,
  type Grows,
  type HandleChoice
} from '../lib/layout-controls';

const GROWS_WORDS: Record<Grows, string> = { up: 'Up', down: 'Down', left: 'Left', right: 'Right' };

/** A saved control as a form is opened on it, to tell whether it has changed since. */
const savedControl = (def: ComponentDefinition, id: string) => JSON.stringify(declaredControls(def).find((c) => c.id === id) ?? null);

type ControlOperation = Extract<EditOperation, { type: 'component.setPartVariable' | 'component.removePartVariable' }>;

/**
 * Save a change of a control, asking first where placements would lose what they set. It is planned on the project as
 * the question was asked of it, and refused if that has moved on, so nothing is lost that was not named.
 */
async function saveControl(op: ControlOperation, name: string, label: string, refused: (message: string) => void): Promise<boolean> {
  const snap = getState().snapshot;
  const def = snap?.state.components[op.definitionId];
  if (!snap || !def) return false;
  const loss = controlLoss(
    snap.state,
    def,
    op.variable,
    op.type === 'component.setPartVariable' ? (op.declaration as PartVariable) : undefined
  );
  if (loss.placements) {
    const removing = op.type === 'component.removePartVariable';
    const ok = await confirmDialog({
      title: removing ? `Remove “${name}”?` : `Change the values “${name}” takes?`,
      body: removing
        ? 'Placements that set this control go back to the component’s own layout.'
        : 'Some placements set this control to a value it would no longer take. Those go back to its starting value.',
      subject: def.name,
      subjectKind: 'component',
      details: [
        { kind: 'lose', text: `Set ${lossWords(loss)}.` },
        { kind: 'undo', text: 'Undo brings the control and these values back together.' }
      ],
      confirmLabel: removing ? 'Remove control' : 'Change control',
      tone: 'caution'
    });
    if (ok !== true) return false;
  }
  const done = await claimRefusals(
    (e) => (refused(e.message), true),
    () => applyOps([loss.placements ? { ...op, clearValues: true } : op], label, undefined, snap.revision)
  );
  return !!done;
}

export function LayoutControls({
  def,
  source,
  blocked,
  onDirty
}: {
  def: ComponentDefinition;
  /** The saved code, whose custom properties are suggested. */
  source: string;
  /** Why nothing can be saved now (the code has unsaved edits), or null. */
  blocked: string | null;
  /** Told whether the open form holds changes not saved yet. */
  onDirty: (dirty: boolean) => void;
}) {
  const uid = useId();
  const list = useRef<HTMLDivElement>(null);
  // The form open, if any, with what it started from: leaving it unsaved is asked about only where they differ.
  const [draft, setDraft] = useState<ControlDraft | null>(null);
  const [from, setFrom] = useState('');
  const saved = useRef('');
  const [tried, setTried] = useState(false);
  const [refused, setRefused] = useState<{ at: string; message: string } | null>(null);
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);
  const controls = declaredControls(def);
  const dirty = !!draft && JSON.stringify(draft) !== from;
  const told = useRef(onDirty);
  told.current = onDirty;
  useEffect(() => told.current(dirty), [dirty]);
  useEffect(() => () => told.current(false), []);
  // A control taken away under its open form (an undo, the AI) can only be added again: its form goes, or stays as a new
  // control's while it holds changes.
  const gone = draft?.id != null && !controls.some((c) => c.id === draft.id);
  useEffect(() => {
    if (!gone) return;
    if (!dirty) return (setDraft(null), setSaid('The control you were changing was removed.'));
    setDraft((d) => d && { ...d, id: null });
    setRefused({ at: 'form', message: 'The control you were changing was removed. Add it again with your changes, or cancel.' });
  }, [gone]);

  const focus = (selector: string) => setTimeout(() => list.current?.querySelector<HTMLElement>(selector)?.focus());
  const open = (next: ControlDraft) => {
    setDraft(next);
    setFrom(JSON.stringify(next));
    saved.current = next.id ? savedControl(def, next.id) : '';
    setTried(false);
    setRefused(null);
    setSaid('');
    focus('.layout-form input');
  };
  const close = (id: string | null) => {
    setDraft(null);
    setRefused(null);
    focus(id ? `[data-control="${id}"] .layout-edit` : '.layout-add');
  };
  const problems = draft ? controlProblems(def, draft) : {};
  const shown = tried ? problems : {};
  const set = (patch: Partial<ControlDraft>) => {
    setDraft((d) => d && { ...d, ...patch });
    setRefused(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // Cmd/Ctrl+S reaches here too: a form with nothing changed has nothing to save.
    if (!draft || busy || blocked || (draft.id && !dirty)) return;
    setTried(true);
    if (Object.keys(problems).length) return focus('.layout-form [aria-invalid="true"]');
    // Changed elsewhere since it was opened, its form would put back what it read then.
    const now = getState().snapshot?.state.components[def.id] ?? def;
    if (draft.id && savedControl(now, draft.id) !== saved.current)
      return setRefused({
        at: 'form',
        message: 'This control was changed elsewhere while you were editing it. Cancel, then choose Change to start from how it is now.'
      });
    const op = controlOperation(def, draft);
    const name = draft.label.trim();
    setBusy(true);
    try {
      const ok = await saveControl(op, name, `${draft.id ? 'Change' : 'Add'} layout control ${name}`, (message) =>
        setRefused({ at: 'form', message })
      );
      if (!ok) return;
      setSaid(`Saved the layout control ${name}.`);
      close(op.variable);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string, name: string) => {
    if (busy || blocked) return;
    setRefused(null);
    setBusy(true);
    try {
      const op = { type: 'component.removePartVariable' as const, definitionId: def.id, variable: id };
      if (!(await saveControl(op, name, `Remove layout control ${name}`, (message) => setRefused({ at: id, message })))) return;
      setSaid(`Removed the layout control ${name}.`);
      close(null);
    } finally {
      setBusy(false);
    }
  };

  const parts = Object.keys(def.parts);
  const named = parts.filter((p) => p !== 'root');
  const partOptions = (ids: string[]) =>
    ids.map((id) => (
      <option key={id} value={id}>
        {id === 'root' ? 'The whole component' : partLabel(def, id)}
      </option>
    ));
  const axes = Object.entries(def.variantAxes ?? {});
  const options = (key: 'variants' | 'handleVariants', label: (axis: string) => string, hint: string) =>
    axes.map(([axisId, axis]) => {
      const chosen = draft![key][axisId] ?? [];
      return (
        <Field key={axisId} label={label(axis.label)} hint={hint}>
          <div className="layout-options">
            {Object.entries(axis.options).map(([optionId, option]) => (
              <label key={optionId} className="schema-check">
                <input
                  type="checkbox"
                  checked={chosen.includes(optionId)}
                  onChange={(e) =>
                    set({
                      [key]: { ...draft![key], [axisId]: e.target.checked ? [...chosen, optionId] : chosen.filter((o) => o !== optionId) }
                    })
                  }
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </Field>
      );
    });
  // Where the code starts the property, when that is not what the form says.
  const starts = draft ? codeStart(source, draft.css) : null;
  const startHint =
    starts !== null && draft!.start.trim() && Number(draft!.start) !== starts
      ? `Your code starts it at ${starts}. Use the same number in both.`
      : undefined;
  const number = (key: 'min' | 'max' | 'step' | 'start' | 'of', label: string, hint?: string) => (
    <Field label={label} error={shown[key]} hint={hint}>
      <input
        className="input"
        inputMode="decimal"
        autoComplete="off"
        value={draft![key]}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </Field>
  );

  const form = draft && (
    <form
      className="layout-form"
      onSubmit={(e) => void submit(e)}
      aria-label={draft.id ? `Change ${draft.label}` : 'New layout control'}
      noValidate
    >
      <fieldset disabled={busy}>
        <div className="layout-form-grid">
          <Field label="Name" error={shown.label} hint="Shown in the Inspector and on the canvas.">
            <input className="input" maxLength={60} value={draft.label} onChange={(e) => set({ label: e.target.value })} />
          </Field>
          <Field
            label="Part"
            error={shown.part}
            hint={draft.id ? 'To set it on another part, remove it and add it there.' : 'The part whose class sets the CSS property.'}
          >
            <select className="select" disabled={!!draft.id} value={draft.part} onChange={(e) => set({ part: e.target.value })}>
              {partOptions(parts)}
            </select>
          </Field>
          <Field label="CSS property" error={shown.css} hint="Your code sets it to the starting value and reads it with var().">
            <input
              className="input mono"
              list={`${uid}-css`}
              placeholder="--copy-share"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              value={draft.css}
              onChange={(e) => set({ css: e.target.value })}
            />
          </Field>
          <datalist id={`${uid}-css`}>
            {unusedProperties(source, def).map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
        <div className="layout-form-grid numbers">
          {number('min', 'Smallest')}
          {number('max', 'Largest')}
          {number('step', 'Step')}
          {number('start', 'Starting value', startHint)}
        </div>
        <Field label="Description" hint="Optional. Helps whoever sets it, and the assistant.">
          <input className="input" maxLength={300} value={draft.description} onChange={(e) => set({ description: e.target.value })} />
        </Field>
        <div className="layout-form-grid">
          <Field label="Canvas handle">
            <select className="select" value={draft.handle} onChange={(e) => set({ handle: e.target.value as HandleChoice })}>
              <option value="none">None, set in the Inspector</option>
              <option value="split">Divider between two parts</option>
              <option value="edge">One edge of a part</option>
            </select>
          </Field>
          {draft.handle === 'split' && (
            <>
              <Field label="First part" hint="Takes the control’s value.">
                <select className="select" value={draft.first} onChange={(e) => set({ first: e.target.value })}>
                  <option value="">Choose a part</option>
                  {partOptions(named)}
                </select>
              </Field>
              <Field label="Second part" error={shown.second} hint="Takes the rest.">
                <select className="select" value={draft.second} onChange={(e) => set({ second: e.target.value })}>
                  <option value="">Choose a part</option>
                  {partOptions(named)}
                </select>
              </Field>
              {number('of', 'Shared out of', 'Such as 12 for a grid of 12 columns.')}
              <Field label="How your CSS divides the row">
                <select className="select" value={draft.sizing} onChange={(e) => set({ sizing: e.target.value as ControlDraft['sizing'] })}>
                  <option value="tracks">By the columns of a grid</option>
                  <option value="space">By the room left after the gap</option>
                </select>
              </Field>
            </>
          )}
          {draft.handle === 'edge' && (
            <>
              <Field label="Part to drag" error={shown.edgePart}>
                <select className="select" value={draft.edgePart} onChange={(e) => set({ edgePart: e.target.value })}>
                  <option value="">Choose a part</option>
                  {partOptions(named)}
                </select>
              </Field>
              <Field label="Edge">
                <select
                  className="select"
                  value={draft.edge}
                  onChange={(e) => {
                    const edge = e.target.value as ControlDraft['edge'];
                    set({ edge, grows: GROWS[edge][0] });
                  }}
                >
                  <option value="top">Top</option>
                  <option value="bottom">Bottom</option>
                  <option value="left">Left</option>
                  <option value="right">Right</option>
                </select>
              </Field>
              <Field label="Drag to increase">
                <select className="select" value={draft.grows} onChange={(e) => set({ grows: e.target.value as Grows })}>
                  {GROWS[draft.edge].map((g) => (
                    <option key={g} value={g}>
                      {GROWS_WORDS[g]}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          )}
        </div>
        {draft.handle !== 'none' && (
          <Field label="Handle name" hint="Optional. Named for the control otherwise.">
            <input
              className="input"
              maxLength={60}
              placeholder={draft.label}
              value={draft.handleLabel}
              onChange={(e) => set({ handleLabel: e.target.value })}
            />
          </Field>
        )}
        <Field label="Quick choices" error={shown.presets} hint="Optional. Named values offered as buttons in the Inspector.">
          <div className="layout-presets">
            {draft.presets.map((p, i) => {
              const change = (patch: Partial<typeof p>) =>
                set({ presets: draft.presets.map((x) => (x.key === p.key ? { ...x, ...patch } : x)) });
              return (
                <div key={p.key} className="layout-preset">
                  <input
                    className="input"
                    aria-label={`Quick choice ${i + 1} name`}
                    placeholder="Balanced"
                    maxLength={60}
                    value={p.label}
                    onChange={(e) => change({ label: e.target.value })}
                  />
                  <input
                    className="input"
                    aria-label={`Quick choice ${i + 1} value`}
                    inputMode="decimal"
                    placeholder="6"
                    value={p.value}
                    onChange={(e) => change({ value: e.target.value })}
                  />
                  <Tooltip label={`Remove quick choice ${i + 1}`}>
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label={`Remove quick choice ${i + 1}`}
                      onClick={() => set({ presets: draft.presets.filter((x) => x.key !== p.key) })}
                    >
                      <Trash2 />
                    </button>
                  </Tooltip>
                </div>
              );
            })}
            {draft.presets.length < 12 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  set({ presets: [...draft.presets, { key: Math.max(0, ...draft.presets.map((p) => p.key + 1)), value: '', label: '' }] })
                }
              >
                <Plus /> Add quick choice
              </button>
            )}
          </div>
        </Field>
        {options('variants', (axis) => `Show for ${axis}`, 'Leave all unticked to show it for every option.')}
        {draft.handle !== 'none' &&
          options('handleVariants', (axis) => `Show the handle for ${axis}`, 'Leave all unticked to show it wherever the control is.')}
      </fieldset>
      {refused?.at === 'form' && (
        <p className="field-error layout-refused" role="alert">
          {refused.message}
        </p>
      )}
      <div className="layout-form-foot">
        {draft.label.trim() && controlId(def, draft) && (
          <span className="field-hint grow">
            Saved as <code className="schema-code">{controlId(def, draft)}</code>
          </span>
        )}
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => close(draft.id)}>
          Cancel
        </button>
        <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !!blocked || (!!draft.id && !dirty)}>
          {draft.id ? 'Save control' : 'Add control'}
        </button>
      </div>
    </form>
  );

  const add = (
    <button type="button" className="btn btn-sm layout-add" disabled={!!draft || !!blocked} onClick={() => open(newControl(def, source))}>
      <Plus /> Add layout control
    </button>
  );

  return (
    <div className="code-props layout-controls" ref={list}>
      <span className="sr-only" role="status">
        {said}
      </span>
      {blocked && (
        <p className="scope-note layout-blocked">
          <Info aria-hidden="true" />
          <span>{blocked}</span>
        </p>
      )}
      {!controls.length && !draft ? (
        <div className="schema-empty">
          <span className="schema-empty-icon" aria-hidden="true">
            <SlidersHorizontal />
          </span>
          <p className="schema-empty-title">No layout controls yet</p>
          <p className="schema-empty-text">
            A layout control is a number your CSS reads, such as how many columns the text takes. Each placement sets its own, in the
            Inspector or by dragging a handle on the canvas.
          </p>
          {add}
        </div>
      ) : (
        <>
          <div className="schema-bar">
            <p className="schema-intro">Each placement sets these for itself, in the Inspector or on the canvas.</p>
            <div className="schema-bar-actions">{add}</div>
          </div>
          <ul className="layout-list">
            {controls.map(({ id, partId, variable, handle }) => (
              <li key={id} className="layout-row" data-control={id}>
                <div className="layout-row-head">
                  <div className="layout-row-text">
                    <span className="layout-row-title">{variable.label}</span>
                    <span className="layout-row-facts">
                      {valueWords(variable)}. {handleWords(def, handle)}.
                    </span>
                    <span className="layout-row-facts">
                      <code className="schema-code">{variable.css}</code> on{' '}
                      {partId === 'root' ? 'the whole component' : partLabel(def, partId)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm layout-edit"
                    aria-label={`Change ${variable.label}`}
                    disabled={!!draft || busy}
                    onClick={() => {
                      const next = controlDraft(def, id, source);
                      if (next) open(next);
                    }}
                  >
                    Change
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost btn-danger"
                    aria-label={`Remove ${variable.label}`}
                    disabled={!!draft || busy || !!blocked}
                    onClick={() => void remove(id, variable.label)}
                  >
                    Remove
                  </button>
                </div>
                {refused?.at === id && (
                  <p className="field-error layout-refused" role="alert">
                    {refused.message}
                  </p>
                )}
                {draft?.id === id && form}
              </li>
            ))}
            {draft && draft.id === null && <li className="layout-row">{form}</li>}
          </ul>
        </>
      )}
    </div>
  );
}
