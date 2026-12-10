import { useEffect, useId, useRef, useState } from 'react';
import { Eye, EyeOff, GripVertical, Plus, X } from 'lucide-react';
import type { StyleValue, TransitionLayer, TransitionValue } from '@shared/types';
import {
  MAX_TRANSITION_LAYERS,
  TRANSITION_GROUPS,
  TRANSITION_PROPERTIES,
  canonicalTransition,
  isTransitionValue,
  presetTransitionLayers,
  readTransitionTime,
  startingTransitionLayer,
  transitionError,
  transitionLayerError,
  timeInUnitOf,
  transitionMs,
  transitionPropertyLabel
} from '@shared/transitions';
import { DraftInput } from '../components/ui';
import { EasingControl } from './EasingControl';
import { Tooltip } from '../components/Tooltip';
import { OptionSelect, type OptionSelectOption } from '../components/OptionSelect';
import { useListDrag } from '../lib/list-drag';
import { movedList } from '../lib/reorder';

type Patch = Partial<{ property: string; duration: string; delay: string | undefined; easing: string | undefined; hidden: boolean }>;

/** The slider's reach: a raw time past it is kept, with the slider at its end. */
const SLIDER_MAX_MS = 3000;
const SLIDER_STEP_MS = 50;

/** Every property a layer can animate, in the picker's groups, each with the CSS it writes beside its name. */
const PROPERTY_OPTIONS: Array<OptionSelectOption<string>> = TRANSITION_PROPERTIES.map((p) => ({
  value: p.value,
  label: p.label,
  group: p.group,
  detail: <code>{Object.hasOwn(TRANSITION_GROUPS, p.value) ? TRANSITION_GROUPS[p.value].properties.join(', ') : p.value}</code>
}));

/**
 * The `transition` value as a list of layers (#4601): add, change, reorder (drag a layer's grip, or press Up and Down on
 * it), hide and remove, each change saving the whole list. A size or state with no list of its own shows the one
 * showing through, and its first change saves a list of its own. A preset shows as the one layer it is, timed as its
 * Duration and Easing time it where it is read, so turning it into a list changes nothing until a layer is changed.
 */
export function TransitionControl({
  label,
  value,
  under,
  underText,
  clears,
  presetTiming,
  describedBy,
  onSet
}: {
  label: string;
  value: StyleValue | undefined;
  /** What shows through where nothing is set here. */
  under: StyleValue | undefined;
  underText: string;
  /**
   * Removing the last layer removes the rule: only for the resting rule of all sizes with nothing beneath it. Any
   * other size or state keeps an empty list, so no transition from elsewhere comes back.
   */
  clears: boolean;
  /** How a preset is timed where it is read: Duration (milliseconds) and Easing, as set here or showing through. */
  presetTiming: { durationMs?: number; easing?: string };
  describedBy?: string;
  /** May be given the revision a change was made against (a drag's start), so a change landing first refuses it. */
  onSet: (v: StyleValue | null, expectedRevision?: number) => unknown;
}) {
  // What was sent and has not come back as the saved value yet, oldest first ('' for the rule removed): the next
  // change is made to the newest, so two made before the first save lands both hold.
  const saved = value === undefined ? '' : JSON.stringify(value);
  const sent = useRef<string[]>([]);
  const [pending, setPending] = useState<string | null>(null);

  // A key per layer, moved with it, so what is being typed in one stays with it through a reorder or a removal.
  const keys = useRef<number[]>([]);
  const nextKey = useRef(0);
  // A list never sent from here (a reset, an undo, another edit) has no layer known to be one of these: they are all
  // new, so nothing typed in one is saved on another.
  const source = saved || JSON.stringify(under ?? null);
  const seen = useRef(source);
  if (seen.current !== source) {
    seen.current = source;
    if (!sent.current.includes(saved)) keys.current = [];
  }
  useEffect(() => {
    const at = sent.current.indexOf(saved);
    sent.current = at < 0 ? [] : sent.current.slice(at + 1);
    setPending(sent.current.at(-1) ?? null);
  }, [saved]);

  const shown: unknown = pending === null ? (value ?? under) : pending === '' ? under : JSON.parse(pending);
  const preset = typeof shown === 'string' ? shown.trim() : null;
  const layers: TransitionLayer[] = isTransitionValue(shown)
    ? shown.transitions
    : preset !== null
      ? presetTransitionLayers(preset, presetTiming.durationMs, presetTiming.easing)
      : [];
  const latest = useRef(layers);
  latest.current = layers;
  // Showing what comes from elsewhere, or a preset read as a list: either is saved as a list here at its first change.
  const draft = pending === null ? value === undefined || typeof value === 'string' : pending === '';

  while (keys.current.length < layers.length) keys.current.push(nextKey.current++);
  keys.current.length = layers.length;

  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  // Where a layer moved from the keyboard went, said aloud: the grip keeps focus, and its new name alone is not always read.
  const [said, setSaid] = useState('');
  const focus = (selector: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(selector)?.focus());

  // `restructured`: layers were added, moved or removed, so a refusal leaves no layer's key known to be its own.
  const save = (next: TransitionLayer[], restructured = false, expectedRevision?: number) => {
    latest.current = next;
    const list: TransitionValue | null =
      !next.length && clears
        ? null
        : // A layer a hand-edited document holds wrong is left for the project to refuse, not tidied.
          transitionError({ transitions: next })
          ? { transitions: next }
          : canonicalTransition({ transitions: next });
    const text = list ? JSON.stringify(list) : '';
    // What is already saved, or on its way, is not sent again: nothing would come back to say it was saved.
    if (text === (sent.current.at(-1) ?? saved)) return;
    sent.current.push(text);
    setPending(text);
    const refused = () => {
      const at = sent.current.indexOf(text);
      if (at < 0) return;
      sent.current.splice(at, 1);
      if (restructured) keys.current = [];
      setPending(sent.current.at(-1) ?? null);
    };
    const result = onSet(list, expectedRevision);
    void Promise.resolve(result).then((r) => (r === null || r === false ? refused() : undefined), refused);
    return result;
  };

  // By key, read when the change is made: a field can commit after its layer has moved or gone.
  const change = (key: number, patch: Patch, expectedRevision?: number) => {
    const at = keys.current.indexOf(key);
    const layer = latest.current[at];
    if (!layer) return;
    const next: TransitionLayer = { ...layer, ...patch };
    for (const k of ['delay', 'easing'] as const) if (next[k] === undefined) delete next[k];
    // A layer a hand-edited document holds wrong is only ever removed, never saved on.
    if (transitionLayerError(next)) return false;
    // A change the stored list cannot hold apart (a zero delay, Ease written out) changes nothing, and saves nothing.
    const stored = (l: TransitionLayer) => JSON.stringify(canonicalTransition({ transitions: [l] }));
    if (stored(next) === stored(layer)) return;
    return save(
      latest.current.map((l, i) => (i === at ? next : l)),
      false,
      expectedRevision
    );
  };
  const move = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= latest.current.length || to >= latest.current.length) return;
    keys.current = movedList(keys.current, from, to);
    save(movedList(latest.current, from, to), true);
  };
  const step = (key: number, by: -1 | 1) => {
    const at = keys.current.indexOf(key);
    const to = at + by;
    if (at < 0 || to < 0 || to >= latest.current.length) return;
    const moved = latest.current[at];
    const name = typeof moved?.property === 'string' ? transitionPropertyLabel(moved.property) : 'Unknown transition';
    move(at, to);
    setSaid(`${name} moved to ${to + 1} of ${latest.current.length}.`);
    focus(`[data-layer="${key}"] [data-grip]`);
  };
  const remove = (key: number) => {
    const at = keys.current.indexOf(key);
    if (at < 0) return;
    const next = latest.current.filter((_, i) => i !== at);
    keys.current.splice(at, 1);
    const after = keys.current[Math.min(at, keys.current.length - 1)];
    save(next, true);
    focus(after === undefined ? '[data-transition-add]' : `[data-layer="${after}"] [data-remove]`);
  };
  const add = () => {
    const used = new Set(latest.current.map((l) => l.property));
    // A first transition for everything; after it, the first single property not yet listed, to be changed in its picker.
    const property = !used.size ? 'all' : (TRANSITION_PROPERTIES.find((p) => p.group !== 'Common' && !used.has(p.value))?.value ?? 'all');
    save([...latest.current, startingTransitionLayer(property)], true);
    focus('li:last-child [data-property] button');
  };

  const drag = useListDrag(
    layers.map((_, i) => String(keys.current[i])),
    (from, to) => move(from, to)
  );

  return (
    <div className="style-transition" ref={root} role="group" aria-label={`${label} layers`} aria-describedby={describedBy}>
      <span className="sr-only" aria-live="polite">
        {said}
      </span>
      {value !== undefined && isTransitionValue(value) && !layers.length && (
        <p className="style-custom-hint">No transition here, whatever shows through.</p>
      )}
      {draft && preset !== null && layers.length > 0 && (
        <p className="style-custom-hint">
          {value === undefined && underText ? 'Showing the preset from elsewhere' : 'Showing the preset'} as a list. A change here saves a
          list of its own.
        </p>
      )}
      {draft && preset === null && underText && layers.length > 0 && (
        <p className="style-custom-hint">Showing the list from elsewhere. A change here saves a list of its own.</p>
      )}
      {layers.length > 0 && (
        <ol {...drag.list}>
          {layers.map((layer, i) => {
            const key = keys.current[i];
            const problem = transitionLayerError(layer);
            const kind = typeof layer?.property === 'string' ? transitionPropertyLabel(layer.property) : 'Unknown transition';
            // Two of a kind are told apart by their place.
            const name = layers.filter((l) => l?.property === layer?.property).length > 1 ? `${kind} ${i + 1}` : kind;
            return (
              <li
                className={`style-transition-layer${layer?.hidden ? ' is-hidden' : ''}${drag.rowClass(i)}`}
                key={key}
                data-layer={key}
                data-reorder
              >
                <div className="style-transition-head">
                  <Tooltip label="Drag to reorder" state="Or press Up and Down">
                    <button
                      type="button"
                      className="icon-btn sm style-transition-grip"
                      aria-label={`Reorder ${name}, ${i + 1} of ${layers.length}`}
                      data-grip
                      {...drag.grip(String(key), '.style-transition-layer')}
                      onKeyDown={(e) => {
                        if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
                        e.preventDefault();
                        step(key, e.key === 'ArrowUp' ? -1 : 1);
                      }}
                    >
                      <GripVertical aria-hidden="true" />
                    </button>
                  </Tooltip>
                  <span className="style-transition-name" id={`${id}-${key}`}>
                    {kind}
                  </span>
                  {!problem && (
                    <Tooltip label={layer.hidden ? 'Show' : 'Hide'}>
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={`Hide ${name}`}
                        aria-pressed={!!layer.hidden}
                        onClick={() => change(key, { hidden: !layer.hidden })}
                      >
                        {layer.hidden ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                      </button>
                    </Tooltip>
                  )}
                  <Tooltip label="Remove">
                    <button type="button" className="icon-btn sm" aria-label={`Remove ${name}`} data-remove onClick={() => remove(key)}>
                      <X aria-hidden="true" />
                    </button>
                  </Tooltip>
                </div>
                {problem ? (
                  <p className="style-custom-hint">{problem} Remove it to go on.</p>
                ) : (
                  <LayerFields
                    layer={layer}
                    name={name}
                    draft={draft}
                    describedBy={describedBy}
                    onChange={(patch, rev) => change(key, patch, rev)}
                  />
                )}
              </li>
            );
          })}
        </ol>
      )}
      <button
        type="button"
        className={`btn sm style-transition-add${value === undefined ? ' is-inherited' : ' is-set'}`}
        data-transition-add
        disabled={layers.length >= MAX_TRANSITION_LAYERS}
        onClick={add}
      >
        <Plus aria-hidden="true" />
        {layers.length >= MAX_TRANSITION_LAYERS ? `At most ${MAX_TRANSITION_LAYERS} transitions` : 'Add a transition'}
      </button>
    </div>
  );
}

function LayerFields({
  layer,
  name,
  draft,
  describedBy,
  onChange
}: {
  layer: TransitionLayer;
  name: string;
  draft: boolean;
  describedBy?: string;
  onChange: (patch: Patch, expectedRevision?: number) => unknown;
}) {
  const pickerName = useId();
  const state = draft ? ' is-inherited' : ' is-set';
  return (
    <div className="style-transition-fields">
      <div className="style-transition-field" data-property>
        <span className="style-piece-name" id={pickerName}>
          Property
        </span>
        <OptionSelect<string>
          className={`style-transition-property${state}`}
          value={layer.property}
          options={PROPERTY_OPTIONS}
          labelledBy={pickerName}
          describedBy={describedBy}
          search={{ label: `Search properties for ${name}`, placeholder: 'Search properties', empty: 'No property matches.' }}
          onChange={(property) => onChange({ property })}
        />
      </div>
      <Duration layer={layer} name={name} state={state} describedBy={describedBy} onChange={onChange} />
      <TimeField
        label="Delay"
        ariaLabel={`${name} delay`}
        value={layer.delay ?? ''}
        placeholder="None"
        signed
        state={state}
        describedBy={describedBy}
        onCommit={(delay) => onChange({ delay: delay ?? undefined })}
      />
      <Easing layer={layer} name={name} describedBy={describedBy} onChange={onChange} />
    </div>
  );
}

/** How long a layer takes: a slider over the usual range, and the time as written, in ms or s. */
function Duration({
  layer,
  name,
  state,
  describedBy,
  onChange
}: {
  layer: TransitionLayer;
  name: string;
  state: string;
  describedBy?: string;
  onChange: (patch: Patch) => unknown;
}) {
  const sliderId = useId();
  const ms = transitionMs(layer.duration) ?? 0;
  const [dragged, setDragged] = useState<number | null>(null);
  // The drag's value, read when it ends: pointer up, a key let go and leaving the slider can each end one.
  const dragging = useRef<number | null>(null);
  useEffect(() => {
    dragging.current = null;
    setDragged(null);
  }, [layer.duration]);
  const commit = () => {
    const n = dragging.current;
    dragging.current = null;
    if (n === null) return;
    if (n === ms) return setDragged(null);
    onChange({ duration: timeInUnitOf(n, layer.duration) });
  };
  const shown = dragged ?? Math.min(ms, SLIDER_MAX_MS);
  return (
    <div className="style-transition-field style-transition-duration">
      <label className="style-piece-name" htmlFor={sliderId}>
        Duration
      </label>
      <input
        id={sliderId}
        type="range"
        className="style-transition-range"
        min={0}
        max={SLIDER_MAX_MS}
        step={SLIDER_STEP_MS}
        value={shown}
        aria-label={`${name} duration`}
        aria-valuetext={dragged === null ? layer.duration : timeInUnitOf(dragged, layer.duration)}
        aria-describedby={describedBy}
        onChange={(e) => {
          dragging.current = Number(e.target.value);
          setDragged(dragging.current);
        }}
        onPointerUp={commit}
        onPointerCancel={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <TimeField
        ariaLabel={`${name} duration, as a time`}
        value={dragged === null ? layer.duration : timeInUnitOf(dragged, layer.duration)}
        placeholder="200ms"
        signed={false}
        state={state}
        describedBy={describedBy}
        onCommit={(duration) => (duration === null ? false : onChange({ duration }))}
      />
    </div>
  );
}

/** A time typed as it is meant: 1.2s stays 1.2s and 1200ms stays 1200ms; a bare number is milliseconds. */
function TimeField({
  label,
  ariaLabel,
  value,
  placeholder,
  signed,
  state,
  describedBy,
  onCommit
}: {
  label?: string;
  ariaLabel: string;
  value: string;
  placeholder: string;
  signed: boolean;
  state: string;
  describedBy?: string;
  /** Null for the field emptied. */
  onCommit: (time: string | null) => unknown;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  const wants = `Use a time such as 200ms or 1.2s${signed ? ' (negative starts it partway)' : ''}, at most 60s.`;
  const input = (
    <DraftInput
      className={`input sm style-input${state}`}
      value={value}
      placeholder={placeholder}
      ariaLabel={ariaLabel}
      check={(t) => (!t.trim() || readTransitionTime(t, signed) !== null ? null : { message: wants })}
      onProblem={(p) => setProblem(p?.message ?? null)}
      onCommit={(t) => {
        if (!t.trim()) return onCommit(null);
        const next = readTransitionTime(t, signed);
        if (next === null) return false;
        return onCommit(next);
      }}
      aria-invalid={problem ? true : undefined}
      aria-describedby={[problem ? problemId : undefined, describedBy].filter(Boolean).join(' ') || undefined}
    />
  );
  return (
    <>
      {label ? (
        <label className="style-transition-field">
          <span className="style-piece-name">{label}</span>
          {input}
        </label>
      ) : (
        input
      )}
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem} <span className="field-saved">Not saved.</span>
        </div>
      )}
    </>
  );
}

/**
 * How a layer speeds up and slows down: the Easing style's own editor (presets, a graph to drag, the CSS), working on
 * this layer's easing. A layer with none is the default, ease, which is stored as no easing at all.
 */
function Easing({
  layer,
  name,
  describedBy,
  onChange
}: {
  layer: TransitionLayer;
  name: string;
  describedBy?: string;
  onChange: (patch: Patch, expectedRevision?: number) => unknown;
}) {
  return (
    <div className="style-transition-field style-transition-easing">
      <span className="style-piece-name">Easing</span>
      <EasingControl
        label={`${name} easing`}
        value={layer.easing}
        under="ease"
        underText=""
        duration={transitionMs(layer.duration) ?? undefined}
        describedBy={describedBy}
        onSet={(v, rev) => onChange({ easing: v === null || v === 'ease' ? undefined : typeof v === 'string' ? v : undefined }, rev)}
      />
    </div>
  );
}
