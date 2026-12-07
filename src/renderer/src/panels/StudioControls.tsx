/**
 * Component Studio's preview choices, the second row of the component band: which option the preview shows on each
 * variant axis, the value each UI state variable is previewed at (a hidden tab, an open drawer, to select and style on
 * the canvas), and the content it is filled with: a sample (offered only when it changes some field) or the content of
 * one of the component's placements, to tune the design for a real page's edge case. A code component's own settings
 * (a choice, a switch, a number, a line of text) can be tried over the sample too, as it has no design to click. A variant's
 * own option is marked "(default)"; a UI state's is marked "(at start)", where a visitor's first view leaves it. Only
 * the view changes; the component's design and where visitors start do not, which the row says in words ("Preview
 * only") rather than in a tooltip. Each kind is its own group; a choice away from the design's own is drawn (its name
 * in full ink) and carries the editor's reset dot.
 * Opened from a placement on a page (#4533), it also offers the surroundings the preview is shown in: as on that page
 * (its surface, colours and type around the placement) or the site's own surface.
 * The preview's width is the editor's own (Desktop, Tablet and Phone in the toolbar).
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react';
import { Columns3, RotateCcw } from 'lucide-react';
import type { ComponentDefinition } from '@shared/types';
import { axesOf } from '@shared/variants';
import { useStore } from '../store';
import { setStudioView, showStudioVariant } from '../lib/actions';
import {
  placementOption,
  studioContent,
  studioContentChoice,
  studioContentValue,
  studioPlacements,
  studioPropBase,
  studioPropFits,
  studioProps,
  studioPropSchemas,
  studioStates,
  studioVariants,
  studioSurround,
  takenSurround,
  type StudioPropSchema,
  type StudioPropValue
} from '@shared/studio';
import { itemStatePositions } from '@shared/ui-state';
import { declaredState } from '@engine/schema';
import { STUDIO_SAMPLES, sampleChanges } from '@shared/studio-samples';
import { Tooltip } from '../components/Tooltip';
import { boardAxes, openStudioBoard } from './StudioBoard';
import { useCanvasPalette } from '../lib/appearance';

export function StudioControls({ def }: { def: ComponentDefinition }) {
  const uid = useId();
  const view = useStore((s) => (s.definitionMode?.definitionId === def.id ? s.definitionMode.studio : undefined));
  const styled = useStore((s) => s.variantStyle);
  const project = useStore((s) => s.snapshot?.state);
  const editMode = useStore((s) => s.mode);
  const palette = useCanvasPalette();
  // Every placement of the component, whose own content can be shown in place of a sample.
  const placements = useMemo(() => (project ? studioPlacements(project, def) : []), [project, def]);
  const chosen = view?.placement
    ? placements.find(
        (p) => p.owner.kind === view.placement!.owner.kind && p.owner.id === view.placement!.owner.id && p.nodeId === view.placement!.nodeId
      )
    : undefined;
  // The placement shown was deleted (or is now another component's): the starting content shows, and the select says so.
  const gone = !!project && !!view?.placement && !chosen;
  useEffect(() => {
    if (gone) setStudioView({ placement: undefined, sample: 'defaults' });
  }, [gone]);
  if (!view) return null;
  const shown = studioVariants(def, view, styled);
  const states = studioStates(def, view);
  const sample = chosen
    ? { hint: `The content of the placement on ${chosen.label}, as it is saved; what it takes from elsewhere shows its starting value` }
    : STUDIO_SAMPLES.find((o) => o.value === view.sample);
  // An item state is previewed at a position among the items the content shows (Long copy has more than the design).
  const sampleProps = studioContent(project, def, view);
  const sampleItems = (list: string) => (Array.isArray(sampleProps?.[list]) ? (sampleProps[list] as unknown[]) : undefined);
  // A sample is offered only when it fills some field differently from the starting content; with none, no Sample select.
  const samples = STUDIO_SAMPLES.filter((o) => o.value === 'defaults' || o.value === view.sample || sampleChanges(def, o.value));
  const contentChoices = samples.length + placements.length;
  const contentValue = studioContentValue(view, placements);
  const chooseContent = (value: string) => {
    const patch = studioContentChoice(value, placements);
    if (patch) setStudioView(patch);
  };
  const axes = axesOf(def);
  // The board compares the options of one axis (the first with several to start with); Preview tries one at a time.
  const compare = boardAxes(def)[0];
  const compareName = compare ? compare[1].label || compare[0] : '';
  const stateRows = Object.entries(states).map(([name, value]) => {
    const declared = declaredState(def, name)!;
    const options =
      declared.type === 'boolean'
        ? [
            { value: 'true', label: 'On', initial: declared.initial },
            { value: 'false', label: 'Off', initial: !declared.initial }
          ]
        : declared.type === 'item'
          ? itemStatePositions(def, declared, sampleItems(declared.list), Number(value)).map((o) => ({
              value: String(o.value),
              label: o.label,
              initial: o.value === declared.initial
            }))
          : declared.options.map((o) => ({ ...o, initial: o.value === declared.initial }));
    return { name, value, declared, options };
  });
  // A code component's own settings (a layout mode, a filter, an item ID), tried over the sample: none while a
  // placement's content is shown, which is shown as it is saved.
  const propRows = view.placement ? [] : studioPropSchemas(def);
  const tried = studioProps(def, view);
  // The surroundings taken from the page the studio was opened from: offered against the site's own surface while it
  // has some. Taken in one palette, they show only in it: in the other, the select says why the site's surface shows.
  const around = takenSurround(view);
  const aroundShown = !!studioSurround(view, palette);
  const takenIn = around
    ? `${around.palette.scheme === 'dark' ? 'Dark' : 'Light'} colors${around.palette.choice === 'system' ? ', following this computer' : ''}`
    : '';
  if (!axes.length && !stateRows.length && !propRows.length && contentChoices < 2 && !around) return null;

  const showOption = (axis: string, option: string) => showStudioVariant(def.id, axis, option);
  const showState = (name: string, value: boolean | string | number) => setStudioView({ states: { ...view.states, [name]: value } });
  // A value the preview already shows without it is let go, so the property reads as unchanged.
  const tryProp = (name: string, value: StudioPropValue | undefined) => {
    const props = { ...view.props };
    if (value === undefined || value === studioPropBase(def, view, name)) delete props[name];
    else props[name] = value;
    setStudioView({ props: Object.keys(props).length ? props : undefined });
  };

  /**
   * One preview choice: its name, its select, then a slot for the reset dot every changed value in the editor carries.
   * The slot is always there (empty while the choice is the design's own), so a select never moves when it changes.
   * Reset leaves focus on the select or, when the reset took the select away (the last sample that differed), on the
   * next preview choice or Done editing.
   */
  const control = (
    key: string,
    name: string,
    changed: string | null,
    reset: () => void,
    select: (id: string) => ReactElement<{ disabled?: boolean }>,
    hint?: string
  ) => {
    const id = `${uid}-${key}`;
    return (
      <div key={key} className={`studio-control${changed ? ' changed' : ''}`}>
        <label htmlFor={id} data-label={name}>
          {name}
        </label>
        <Tooltip state={hint}>{select(id)}</Tooltip>
        <span className="studio-reset-slot">
          {changed && (
            <Tooltip label="Reset" state={changed}>
              <button
                type="button"
                className="reset-dot"
                aria-label={changed}
                onClick={(e) => {
                  const band = e.currentTarget.closest('.mode-band');
                  reset();
                  requestAnimationFrame(() =>
                    (
                      document.getElementById(id) ??
                      band?.querySelector<HTMLElement>('.studio-controls select') ??
                      band?.querySelector<HTMLElement>('.mode-band-done')
                    )?.focus()
                  );
                }}
              >
                <RotateCcw aria-hidden="true" />
              </button>
            </Tooltip>
          )}
        </span>
      </div>
    );
  };

  return (
    <div className="studio-controls" role="group" aria-label="Preview only. The design and where visitors start stay as they are.">
      <span className="studio-caption" aria-hidden="true">
        Preview only
      </span>
      {around && (
        <div className="studio-group" role="group" aria-label="Surroundings">
          {control(
            'surround',
            'Surroundings',
            view.surface === 'site' ? `Show it as on ${around.label} again` : null,
            () => setStudioView({ surface: undefined }),
            (id) => (
              <select
                id={id}
                className="select sm"
                data-studio-surround
                value={view.surface === 'site' ? 'site' : 'page'}
                onChange={(e) => setStudioView({ surface: e.target.value === 'site' ? 'site' : undefined })}
              >
                <option value="page">As on {around.label}</option>
                <option value="site">Site default</option>
              </select>
            ),
            view.surface === 'site'
              ? 'The site’s own background, colors and type'
              : aroundShown
                ? `The background, colors and type around it on ${around.label}`
                : `Taken in ${takenIn}, so the site’s own background, colors and type show until the canvas is back in them`
          )}
        </div>
      )}
      {contentChoices > 1 && (
        <div className="studio-group" role="group" aria-label="Sample content">
          {control(
            'sample',
            'Sample',
            contentValue !== 'defaults' ? 'Show the starting content again' : null,
            () => setStudioView({ sample: 'defaults', placement: undefined }),
            (id) => (
              <select id={id} className="select sm" data-studio-sample value={contentValue} onChange={(e) => chooseContent(e.target.value)}>
                {samples.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
                {placements.length > 0 && (
                  <optgroup label="Content of a placement">
                    {placements.map((p) => (
                      <option key={p.key} value={placementOption(p)} data-studio-placement={p.key}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            ),
            sample?.hint
          )}
        </div>
      )}
      {axes.length > 0 && (
        <div className="studio-group" role="group" aria-label="Variants">
          {axes.map(([axis, a]) => {
            const name = a.label || axis;
            return control(
              `axis-${axis}`,
              name,
              shown[axis] !== a.default ? `Show ${name} at its default, ${a.options[a.default]?.label || a.default}` : null,
              () => showOption(axis, a.default),
              (id) => (
                <select
                  id={id}
                  className="select sm"
                  data-studio-axis={axis}
                  value={shown[axis]}
                  onChange={(e) => showOption(axis, e.target.value)}
                >
                  {Object.entries(a.options).map(([oid, o]) => (
                    <option key={oid} value={oid}>
                      {o.label || oid}
                      {oid === a.default ? ' (default)' : ''}
                    </option>
                  ))}
                </select>
              )
            );
          })}
          {compare && (
            <Tooltip
              state={
                view.board
                  ? 'The board is open on the canvas'
                  : `See every ${compareName} option side by side, at this width and with this content`
              }
            >
              <button
                type="button"
                className="btn btn-sm studio-board-open"
                data-studio-board-open
                aria-pressed={!!view.board}
                disabled={editMode !== 'edit'}
                onClick={() => openStudioBoard(view.board ?? compare[0])}
              >
                <Columns3 aria-hidden="true" />
                Compare
              </button>
            </Tooltip>
          )}
        </div>
      )}
      {propRows.length > 0 && (
        <div className="studio-group" role="group" aria-label="Properties">
          {propRows.map(([name, schema]) => {
            const label = schema.label || name;
            const changed = Object.hasOwn(tried, name);
            const base = studioPropBase(def, view, name);
            const value = changed ? tried[name] : base;
            return control(
              `prop-${name}`,
              label,
              changed ? `Show ${label} ${view.sample === 'defaults' ? 'at its starting value' : 'as the sample fills it'}` : null,
              () => tryProp(name, undefined),
              // A value tried under another sample that this one already shows is still held: committing lets it go.
              // Keyed by the component, so text typed for one is never applied to the next one opened.
              (id) => (
                <PropInput
                  key={def.id}
                  id={id}
                  name={name}
                  schema={schema}
                  value={value}
                  held={!changed && !!view.props && Object.hasOwn(view.props, name)}
                  onChange={(v) => tryProp(name, v)}
                />
              ),
              schema.description
            );
          })}
        </div>
      )}
      {stateRows.length > 0 && (
        <div className="studio-group" role="group" aria-label="UI states, as a visitor’s click would leave them">
          {stateRows.map(({ name, value, declared, options }) => {
            const label = declared.label || name;
            const start = options.find((o) => o.initial);
            const parse = (v: string) => (declared.type === 'boolean' ? v === 'true' : declared.type === 'item' ? Number(v) : v);
            return control(
              `state-${name}`,
              label,
              value !== declared.initial ? `Show ${label} where visitors start${start ? `, ${start.label || start.value}` : ''}` : null,
              () => showState(name, declared.initial),
              (id) => (
                <select
                  id={id}
                  className="select sm"
                  data-studio-state={name}
                  value={String(value)}
                  onChange={(e) => showState(name, parse(e.target.value))}
                >
                  {options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label || o.value}
                      {o.initial ? ' (at start)' : ''}
                    </option>
                  ))}
                </select>
              )
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * A preview value for one property: a choice or a switch as a select (its starting value marked "(default)"), a
 * number or text as a field that applies on Enter (Cmd or Ctrl+Enter for text over several lines) or on leaving it,
 * Escape putting back what it shows. A value the property would refuse (past its limits, a required one left empty, a
 * date not written YYYY-MM-DD) is not applied and the field goes back to what the preview shows.
 */
function PropInput({
  id,
  name,
  schema,
  value,
  held,
  onChange
}: {
  id: string;
  name: string;
  schema: StudioPropSchema;
  value: unknown;
  held: boolean;
  onChange: (v: StudioPropValue) => void;
}) {
  if (schema.type === 'boolean' || schema.type === 'enum') {
    // A required choice is never offered empty, which the preview would refuse.
    const options =
      schema.type === 'boolean'
        ? [
            { value: 'true', label: 'On' },
            { value: 'false', label: 'Off' }
          ]
        : schema.options.filter((o) => studioPropFits(schema, o.value) || o.value === String(value));
    return (
      <select
        id={id}
        className="select sm"
        data-studio-prop={name}
        value={String(value)}
        onChange={(e) => onChange(schema.type === 'boolean' ? e.target.value === 'true' : e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label || o.value}
            {o.value === String(schema.default) ? ' (default)' : ''}
          </option>
        ))}
      </select>
    );
  }
  return <PropField id={id} name={name} schema={schema} value={value == null ? '' : String(value)} held={held} onChange={onChange} />;
}

function PropField({
  id,
  name,
  schema,
  value,
  held,
  onChange
}: {
  id: string;
  name: string;
  schema: StudioPropSchema & { type: 'string' | 'number' };
  value: string;
  held: boolean;
  onChange: (v: StudioPropValue) => void;
}) {
  const [draft, setDraft] = useState(value);
  // Whether the author has typed in the field since it last showed what the preview shows.
  const typed = useRef(false);
  // What the preview shows changed from elsewhere (a reset, another sample): the field shows it, unless the author has
  // typed in it, whose text is kept to apply over the new value.
  useEffect(() => {
    if (!typed.current) setDraft(value);
  }, [value]);
  const revert = (field: HTMLInputElement | HTMLTextAreaElement) => {
    typed.current = false;
    // A half-typed date reads as empty, so the draft may not change: the field itself is cleared of it too.
    field.value = value;
    setDraft(value);
  };
  /** Apply what was typed; with Enter (`asked`), also let go of a value held from another sample that this one shows. */
  const commit = (field: HTMLInputElement | HTMLTextAreaElement, asked: boolean) => {
    // A date half typed reads as empty: it is put back, never taken as clearing the date.
    if ('validity' in field && field.validity.badInput) return revert(field);
    if (!typed.current && !(asked && held)) return;
    typed.current = false;
    const next = schema.type === 'number' ? (draft.trim() === '' ? NaN : Number(draft)) : draft;
    if (!studioPropFits(schema, next)) return revert(field);
    if (String(next) !== value || held) onChange(next);
  };
  const keys = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      commit(e.currentTarget, true);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      revert(e.currentTarget);
    }
  };
  const number = schema.type === 'number';
  // A date is one date, whatever else its schema says.
  const multiline = schema.type === 'string' && !!schema.multiline && schema.format !== 'date';
  const common = {
    id,
    'data-studio-prop': name,
    value: draft,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      typed.current = true;
      setDraft(e.target.value);
    },
    onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => commit(e.currentTarget, false),
    onKeyDown: keys
  };
  if (multiline) return <textarea {...common} className="textarea sm studio-prop-input" rows={1} maxLength={schema.maxLength} />;
  return (
    <input
      {...common}
      className="input sm studio-prop-input"
      type={number ? 'number' : schema.type === 'string' && schema.format === 'date' ? 'date' : 'text'}
      {...(schema.type === 'number' ? { min: schema.min, max: schema.max, step: schema.step ?? 'any' } : { maxLength: schema.maxLength })}
    />
  );
}
