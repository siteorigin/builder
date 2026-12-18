import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Eye, EyeOff, Link2, Link2Off, X } from 'lucide-react';
import type { StyleValue, TransformLayer, TransformValue } from '@shared/types';
import {
  MAX_TRANSFORM_LAYERS,
  TRANSFORM_KINDS,
  TRANSFORM_NAMES,
  axesOf,
  axisGrammar,
  canonicalTransform,
  isTransformValue,
  isZero,
  startingTransformLayer,
  transformError,
  transformLayerError,
  transformLayerSummary,
  type Axis,
  type AxisGrammar,
  type TransformKind
} from '@shared/transforms';
import { DraftInput } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { useStore } from '../store';
import { AXIS_WANTS, NEUTRAL, SKEW_SLIDER, SLIDER, readAxis, sliderReading, sliderText } from '../lib/transform-fields';
import { axisScrub } from '../lib/scrub';
import { useScrub } from '../lib/use-scrub';

type Patch = Partial<Record<Axis, string>>;
/** Which field a drag is on: an axis of a layer (by its key), or the stack's own perspective. */
type DragTarget = { key: number; patch: Patch } | { key: 'perspective'; perspective: string };

const AXIS_NAMES: Record<Axis, string> = { x: 'X', y: 'Y', z: 'Z' };

/**
 * The layers of a `transform` stack (#4600): add, change, reorder, hide and remove, each change saving the whole stack,
 * and its self perspective, always written first. Every axis is a slider beside its text: the slider keeps the text's
 * unit, and is off while the text is an expression the slider cannot read, which can still be typed. A size or state
 * with no stack of its own shows the one showing through, and its first change saves a stack of its own.
 *
 * Read as the sequence it is (#6844), as background layers are (#5952): the row's whole width under its name, the
 * order it applies in said once, then one numbered line a layer, its name over what it does, with its actions. One layer
 * is open at a time, its axes under the stack, so every line stays where it is while one is adjusted; a hidden layer
 * says so on its line.
 */
export function TransformControl({
  label,
  value,
  under,
  underText,
  underFrom,
  scope,
  resets,
  clears,
  describedBy,
  onSet,
  onPreview
}: {
  label: string;
  value: StyleValue | undefined;
  /** What shows through where nothing is set here. */
  under: StyleValue | undefined;
  underText: string;
  /** Where what shows through comes from ("From All sizes"), for the line that says a change makes a copy. */
  underFrom?: string;
  /** The size being edited: a change to a stack showing through makes a copy for it. */
  scope?: string;
  /** Whether the row's Reset takes this size's own stack away, so the one beneath shows again. */
  resets?: boolean;
  /**
   * Removing the last layer (with no perspective) removes the rule: only for the resting rule of all sizes with nothing
   * beneath it. Any other size or state keeps an empty stack, so no transform from elsewhere comes back.
   */
  clears: boolean;
  describedBy?: string;
  /**
   * `expectedRevision`: a drag's save applies only to the project as it was when the drag began. `ownStep`: a step of
   * its own in History, as a drag let go is (#5204).
   */
  onSet: (v: StyleValue | null, expectedRevision?: number, opts?: { ownStep?: boolean }) => unknown;
  /** The stack while a slider is dragged, before its save; null takes that off again. */
  onPreview?: (v: StyleValue | null) => void;
}) {
  // What was sent and has not come back as the saved value yet, oldest first ('' for the rule removed): the next
  // change is made to the newest, so two made before the first save lands both hold.
  const saved = value === undefined ? '' : JSON.stringify(value);
  const sent = useRef<string[]>([]);
  // This control's saves not answered yet (see `saving`).
  const inFlight = useRef(0);
  const [pending, setPending] = useState<string | null>(null);

  // A key per layer, moved with it, so what is being typed in one stays with it through a reorder or a removal.
  const keys = useRef<number[]>([]);
  const nextKey = useRef(0);
  // Whether each scale's X and Y move together, by key: together unless set apart here, or saved apart.
  const [linked, setLinked] = useState<Map<number, boolean>>(() => new Map());
  // A stack never sent from here (a reset, an undo, another edit) has no layer known to be one of these: they are all
  // new, so nothing typed in one is saved on another.
  const source = saved || JSON.stringify(under ?? null);
  const seen = useRef(source);
  // Whether the stack that arrived last is one sent from here.
  const own = useRef(false);
  if (seen.current !== source) {
    seen.current = source;
    own.current = sent.current.includes(saved);
    if (!own.current) keys.current = [];
  }
  useEffect(() => {
    const at = sent.current.indexOf(saved);
    sent.current = at < 0 ? [] : sent.current.slice(at + 1);
    setPending(sent.current.at(-1) ?? null);
  }, [saved]);

  const shown: unknown = pending === null ? (value ?? under) : pending === '' ? under : JSON.parse(pending);
  const stack: TransformValue = isTransformValue(shown) ? shown : { transforms: [] };
  const layers = stack.transforms;
  const latest = useRef(stack);
  latest.current = stack;
  const draft = pending === null ? value === undefined : pending === '';

  while (keys.current.length < layers.length) keys.current.push(nextKey.current++);
  keys.current.length = layers.length;

  // The drag under way: its field's value, shown and previewed until it is saved or called off, and the project's
  // revision when it began, which its save is made against (none while a save of this control's is still on its way:
  // the project it would be made against is not known yet, and the drag starts from that save).
  const [drag, setDrag] = useState<(DragTarget & { revision: number | undefined }) | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const preview = useRef(onPreview);
  preview.current = onPreview;
  // Each gesture's number: a save coming back refused takes its preview off only while no later gesture has begun.
  const gesture = useRef(0);
  // A drag ended by a value arriving stays ended until its slider is let go: moving on does not start it again.
  const called = useRef(false);
  // A stack from elsewhere (an undo, another editor's change) arriving ends a drag: it is not saved over it, and its
  // preview goes. This control's own save coming back does not: a nudge begun on top of it goes on from it.
  useEffect(() => {
    if (own.current) return;
    if (dragRef.current) {
      preview.current?.(null);
      called.current = true;
    }
    dragRef.current = null;
    setDrag(null);
  }, [source]);
  // Nor does a drag outlive the control.
  useEffect(() => () => void (dragRef.current && preview.current?.(null)), []);

  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  // The layer open for editing, by key: the one opened here, else none (a stack reads as its lines first), unless the
  // stack is one layer, which is open. Null: closed here, and kept closed.
  const [opened, setOpened] = useState<number | null | undefined>(undefined);
  // What a move up or down did, for a screen reader: the layer's new place.
  const [said, setSaid] = useState('');
  const focus = (selector: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(selector)?.focus());

  // `restructured`: layers were added, moved or removed, so a refusal leaves no layer's key known to be its own.
  const save = (next: TransformValue, restructured = false, revision?: number, opts?: { ownStep?: boolean }) => {
    latest.current = next;
    const empty = !next.transforms.length && next.perspective === undefined;
    const stored: TransformValue | null =
      empty && clears
        ? null
        : // A layer a hand-edited document holds wrong is left for the project to refuse, not tidied.
          transformError(next)
          ? next
          : canonicalTransform(next);
    const text = stored ? JSON.stringify(stored) : '';
    sent.current.push(text);
    setPending(text);
    const refused = () => {
      const at = sent.current.indexOf(text);
      if (at < 0) return;
      sent.current.splice(at, 1);
      if (restructured) keys.current = [];
      setPending(sent.current.at(-1) ?? null);
    };
    const result = onSet(stored, revision, opts);
    inFlight.current++;
    const answered = () => void inFlight.current--;
    void Promise.resolve(result)
      .then((r) => (r === null || r === false ? refused() : undefined), refused)
      .finally(answered);
    return result;
  };
  const withLayers = (transforms: TransformLayer[]): TransformValue => ({ ...latest.current, transforms });

  // By key, read when the change is made: a field can commit after its layer has moved or gone.
  const change = (key: number, patch: Patch & { hidden?: boolean }, revision?: number, opts?: { ownStep?: boolean }) => {
    const at = keys.current.indexOf(key);
    const layer = latest.current.transforms[at];
    if (!layer) return;
    const next = { ...layer, ...patch } as TransformLayer;
    if (next.hidden === false) delete next.hidden;
    // A layer a hand-edited document holds wrong is only ever removed, never saved on.
    if (transformLayerError(next)) return false;
    if (JSON.stringify(next) === JSON.stringify(layer)) return;
    return save(withLayers(latest.current.transforms.map((l, i) => (i === at ? next : l))), false, revision, opts);
  };
  const setPerspective = (text: string | null, revision?: number, opts?: { ownStep?: boolean }) => {
    const { perspective: was, ...rest } = latest.current;
    const next: TransformValue = text === null || isZero(text, 'perspective') ? rest : { ...rest, perspective: text };
    if (next.perspective === was) return;
    return save(next, false, revision, opts);
  };
  const move = (key: number, by: -1 | 1) => {
    const at = keys.current.indexOf(key);
    const to = at + by;
    if (at < 0 || to < 0 || to >= latest.current.transforms.length) return;
    const next = [...latest.current.transforms];
    [next[at], next[to]] = [next[to], next[at]];
    [keys.current[at], keys.current[to]] = [keys.current[to], keys.current[at]];
    save(withLayers(next), true);
    const kind = next[to]?.kind;
    setSaid(`${kind && Object.hasOwn(TRANSFORM_NAMES, kind) ? TRANSFORM_NAMES[kind] : 'Transform'} moved to ${to + 1} of ${next.length}.`);
    focus(`[data-layer="${key}"] [data-move="${by < 0 ? 'up' : 'down'}"]`);
  };
  const remove = (key: number) => {
    const at = keys.current.indexOf(key);
    if (at < 0) return;
    const next = latest.current.transforms.filter((_, i) => i !== at);
    keys.current.splice(at, 1);
    const after = keys.current[Math.min(at, keys.current.length - 1)];
    save(withLayers(next), true);
    focus(after === undefined ? '[data-transform-add]' : `[data-layer="${after}"] [data-remove]`);
  };

  // The stack with the drag's field as it is now.
  const dragged = (d: DragTarget): TransformValue => {
    if (d.key === 'perspective') {
      const { perspective: _, ...rest } = latest.current;
      return isZero(d.perspective, 'perspective') ? rest : { ...rest, perspective: d.perspective };
    }
    const at = keys.current.indexOf(d.key);
    return withLayers(latest.current.transforms.map((l, i) => (i === at ? ({ ...l, ...d.patch } as TransformLayer) : l)));
  };
  const dragTo = (d: DragTarget) => {
    if (called.current) return;
    if (!dragRef.current) gesture.current++;
    // Without one while a save is unanswered or a stack sent from here is not the one saved yet; a save that changed
    // nothing (two like layers swapped) is the one saved, and the drag is checked against the project as it is.
    const waiting = inFlight.current > 0 || sent.current.some((t) => t !== saved);
    const revision = dragRef.current ? dragRef.current.revision : waiting ? undefined : useStore.getState().snapshot?.revision;
    const next = { ...d, revision };
    dragRef.current = next;
    setDrag(next);
    const stack = dragged(d);
    if (!transformError(stack)) preview.current?.(canonicalTransform(stack));
  };
  const endDrag = (commit: boolean) => {
    called.current = false;
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    setDrag(null);
    const mine = gesture.current;
    const off = () => {
      if (gesture.current === mine && !dragRef.current) preview.current?.(null);
    };
    // Called off, let go where it began, or its layer gone meanwhile: the page shows what is saved.
    const gone = d.key !== 'perspective' && !keys.current.includes(d.key);
    if (!commit || gone || JSON.stringify(dragged(d)) === JSON.stringify(latest.current)) return off();
    // A step of its own in History: Undo takes back the drag, and nothing typed just before it.
    const own = { ownStep: true };
    const result = d.key === 'perspective' ? setPerspective(d.perspective, d.revision, own) : change(d.key, d.patch, d.revision, own);
    // Refused (the project changed since the drag began): the same. A save hands the preview over to itself.
    if (result === false) off();
    else void Promise.resolve(result).then((r) => (r === null || r === false ? off() : undefined), off);
  };

  // A save of the stack still unanswered: an axis is dragged only from a stack the project holds, so each drag let go is
  // saved, never put in the place of another still waiting.
  const saving = () => inFlight.current > 0;
  const isLinked = (key: number, layer: TransformLayer) => linked.get(key) ?? layer.x.trim() === layer.y.trim();
  // X and Y of a linked scale move as one: a drag or a typed value on either writes both, in one save.
  const patchFor = (key: number, layer: TransformLayer, axis: Axis, text: string): Patch =>
    layer.kind === 'scale' && axis !== 'z' && isLinked(key, layer) ? { x: text, y: text } : { [axis]: text };

  /** A layer's kind, and its name for assistive technology: two of a kind are told apart by their place. */
  const named = (layer: TransformLayer, i: number) => {
    const kind =
      typeof layer?.kind === 'string' && Object.hasOwn(TRANSFORM_NAMES, layer.kind) ? TRANSFORM_NAMES[layer.kind] : 'Unknown transform';
    return { kind, name: layers.filter((l) => l?.kind === layer?.kind).length > 1 ? `${kind} ${i + 1}` : kind };
  };
  // The layer open: the one opened here while it is still in the stack, else the only layer.
  const openKey =
    opened === null ? null : opened !== undefined && keys.current.includes(opened) ? opened : layers.length === 1 ? keys.current[0] : null;
  const openAt = openKey === null ? -1 : keys.current.indexOf(openKey);

  /** A layer as it shows: with the drag under way on it, so its line and its fields say the same while it moves. */
  const asShown = (layer: TransformLayer, key: number) =>
    drag && drag.key === key ? ({ ...layer, ...drag.patch } as TransformLayer) : layer;
  /**
   * After a layer opens, its axes are scrolled into view by as little as it takes, with its line kept in view where
   * both fit: nothing moves when they already show (#5952's reveal).
   */
  const reveal = (key: number) =>
    requestAnimationFrame(() => {
      const body = root.current?.querySelector(`[data-layer-body="${key}"]`);
      const line = root.current?.querySelector(`[data-layer="${key}"]`);
      body?.scrollIntoView({ block: 'nearest' });
      line?.scrollIntoView({ block: 'nearest' });
      body?.scrollIntoView({ block: 'nearest' });
    });

  const axisFields = (layer: TransformLayer, key: number, name: string) => {
    const shownLayer = asShown(layer, key);
    return axesOf(layer.kind).map((axis) => {
      const grammar = axisGrammar(layer.kind, axis);
      const text = (shownLayer as Record<Axis, string>)[axis];
      return (
        <AxisField
          key={axis}
          name={AXIS_NAMES[axis]}
          label={`${name} ${AXIS_NAMES[axis]}`}
          value={text}
          grammar={grammar}
          ranges={layer.kind === 'skew' ? SKEW_SLIDER : undefined}
          draft={draft}
          describedBy={describedBy}
          onDrag={(next) => dragTo({ key, patch: patchFor(key, layer, axis, next) })}
          onDragEnd={endDrag}
          busy={saving}
          onCommit={(next) => change(key, patchFor(key, layer, axis, next))}
        />
      );
    });
  };

  const perspectiveText = drag?.key === 'perspective' ? drag.perspective : (stack.perspective ?? '');
  const detail = openAt < 0 ? null : { key: openKey!, i: openAt, layer: layers[openAt], ...named(layers[openAt], openAt) };
  const detailProblem = detail ? transformLayerError(detail.layer) : null;
  const together = !!detail && !detailProblem && detail.layer.kind === 'scale' && isLinked(detail.key, detail.layer);
  return (
    <div
      className={`style-layers style-transform${draft ? ' is-inherited' : ''}`}
      ref={root}
      role="group"
      aria-label={`${label} layers`}
      aria-describedby={describedBy}
    >
      <span className="sr-only" aria-live="polite">
        {said}
      </span>
      {value !== undefined && !layers.length && stack.perspective === undefined && (
        <p className="style-custom-hint">No transform here, whatever shows through.</p>
      )}
      {draft && underText && (layers.length > 0 || stack.perspective !== undefined) && (
        <p className="style-custom-hint">
          Uses the transforms {underFrom ? underFrom.replace(/^From /, 'from ') : 'from elsewhere'}. A change here makes a copy for{' '}
          {scope === undefined || scope === 'base' ? 'this one' : 'this size'}.
        </p>
      )}
      {!draft &&
        isTransformValue(under) &&
        (under.transforms.length > 0 || under.perspective !== undefined) &&
        (layers.length > 0 || stack.perspective !== undefined) && (
          // Where the note above was: a first change here (hiding one to compare) leaves every line where it was. Reset
          // is named only where it brings back what shows through (not a stack it started with).
          <p className="style-custom-hint">
            Set here, in place of the transforms {underFrom ? underFrom.replace(/^From /, 'from ') : 'from elsewhere'}.
            {resets && ' Reset to use those again.'}
          </p>
        )}
      {layers.length > 0 && (
        // How the stack and the fields above it combine: CSS applies translate, rotate and scale, then the list in order,
        // all about the transform origin (CSS Transforms 2, the current transformation matrix).
        <p className="style-custom-hint style-transform-order">
          Shift, Rotate and Scale above apply first, then these from the top down. Turns, scales and skews pivot on the transform origin
          below.
        </p>
      )}
      {(layers.length > 0 || stack.perspective !== undefined) && (
        <div className="style-transform-perspective">
          <AxisField
            name="Perspective"
            label={`${label} perspective`}
            value={perspectiveText}
            blank="None"
            grammar="perspective"
            draft={draft}
            describedBy={[`${id}-depth`, describedBy].filter(Boolean).join(' ')}
            onDrag={(next) => dragTo({ key: 'perspective', perspective: next })}
            onDragEnd={endDrag}
            busy={saving}
            onCommit={(next) => setPerspective(next)}
          />
          <p className="style-custom-hint" id={`${id}-depth`}>
            Smaller distances deepen X and Y turns. 0 is none.
          </p>
        </div>
      )}
      {layers.length > 0 && (
        <ol>
          {layers.map((layer, i) => {
            const key = keys.current[i];
            const problem = transformLayerError(layer);
            const { kind, name } = named(layer, i);
            const isOpen = key === openKey;
            const hidden = !problem && !!layer.hidden;
            const summary = problem ? 'Can’t be shown' : transformLayerSummary(asShown(layer, key));
            return (
              <li className={`style-layer${isOpen ? ' is-open' : ''}${hidden ? ' is-hidden' : ''}`} key={key} data-layer={key}>
                <div className="style-layer-head">
                  <button
                    type="button"
                    className="style-layer-toggle"
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? `${id}-body` : undefined}
                    // Named in so many words: its place, kind, state and summary are separate lines. Its place tells two
                    // of a kind apart, so its kind is said once.
                    aria-label={`${kind}, ${i + 1} of ${layers.length}${hidden ? ', hidden' : ''}, ${summary}`}
                    data-layer-open
                    onClick={() => {
                      setOpened(isOpen ? null : key);
                      if (!isOpen) reveal(key);
                    }}
                  >
                    <ChevronRight className="style-layer-chevron" aria-hidden="true" />
                    <span className="style-transform-step" aria-hidden="true">
                      {i + 1}
                    </span>
                    <span className="style-layer-text" aria-hidden="true">
                      <span className="style-layer-kind">
                        {kind}
                        {hidden && <span className="badge style-transform-hidden">Hidden</span>}
                      </span>
                      <span className="style-layer-summary">{summary}</span>
                    </span>
                  </button>
                  {isOpen && !problem && (
                    // The way from an open line to its axes by keyboard, past the lines and the menu between them:
                    // seen only while it has focus.
                    <button
                      type="button"
                      className="style-layer-skip"
                      data-layer-skip
                      onClick={() => focus(`[data-layer-body="${key}"] input`)}
                    >
                      Edit {name}
                    </button>
                  )}
                  {!problem && (
                    <Tooltip label={layer.hidden ? 'Show' : 'Hide'}>
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={`Hide ${name}`}
                        aria-pressed={!!layer.hidden}
                        data-hide
                        onClick={() => change(key, { hidden: !layer.hidden })}
                      >
                        {layer.hidden ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                      </button>
                    </Tooltip>
                  )}
                  <Tooltip label={i === 0 ? 'Already first' : 'Move up'}>
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label={`Move ${name} up`}
                      aria-disabled={i === 0 || undefined}
                      data-move="up"
                      onClick={() => move(key, -1)}
                    >
                      <ArrowUp aria-hidden="true" />
                    </button>
                  </Tooltip>
                  <Tooltip label={i === layers.length - 1 ? 'Already last' : 'Move down'}>
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label={`Move ${name} down`}
                      aria-disabled={i === layers.length - 1 || undefined}
                      data-move="down"
                      onClick={() => move(key, 1)}
                    >
                      <ArrowDown aria-hidden="true" />
                    </button>
                  </Tooltip>
                  <Tooltip label="Remove">
                    <button type="button" className="icon-btn sm" aria-label={`Remove ${name}`} data-remove onClick={() => remove(key)}>
                      <X aria-hidden="true" />
                    </button>
                  </Tooltip>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <select
        className="select sm style-select style-transform-add"
        aria-label={`Add to ${label.toLowerCase()}`}
        data-transform-add
        value=""
        disabled={layers.length >= MAX_TRANSFORM_LAYERS}
        onChange={(e) => {
          if (!e.target.value) return;
          const next = [...latest.current.transforms, startingTransformLayer(e.target.value as TransformKind)];
          // The layer added opens: it takes the next key when the stack it is in is shown.
          const added = nextKey.current;
          setOpened(added);
          save(withLayers(next), true);
          reveal(added);
          // The full stack's menu is disabled, so focus goes to the layer just added, open, to its first axis.
          if (next.length >= MAX_TRANSFORM_LAYERS) focus(`[data-layer-body="${added}"] input`);
        }}
      >
        <option value="">
          {layers.length >= MAX_TRANSFORM_LAYERS ? `At most ${MAX_TRANSFORM_LAYERS} transforms` : 'Add a transform…'}
        </option>
        {TRANSFORM_KINDS.map((k) => (
          <option key={k} value={k}>
            {TRANSFORM_NAMES[k]}
          </option>
        ))}
      </select>
      {detail && (
        // The open layer's axes, under the whole stack rather than inside it, so every line stays put and one click away
        // while one is adjusted (#5952).
        <div
          // Its own fields for each layer: what one was given (a refused value, a drag) never shows on another.
          key={detail.key}
          className={`style-layer-detail style-transform-detail${detail.layer?.hidden ? ' is-hidden' : ''}`}
          id={`${id}-body`}
          data-layer-body={detail.key}
          role="group"
          aria-label={detail.name}
        >
          {(layers.length > 1 || detail.layer?.hidden || together || detail.layer?.kind === 'scale') && (
            <div className="style-transform-detail-head">
              <p className="style-layer-detail-title" aria-hidden="true">
                {detail.kind}
                {layers.length > 1 && (
                  <span className="style-transform-place">
                    , {detail.i + 1} of {layers.length}
                  </span>
                )}
              </p>
              {detail.layer?.hidden && <span className="badge style-transform-hidden">Hidden</span>}
              {!detailProblem && detail.layer.kind === 'scale' && (
                <Tooltip label={together ? 'Scale X and Y apart' : 'Scale X and Y together'}>
                  <button
                    type="button"
                    className="icon-btn sm style-transform-link"
                    aria-label={`Link ${detail.name} X and Y`}
                    aria-pressed={together}
                    data-link
                    onClick={() => setLinked((m) => new Map(m).set(detail.key, !together))}
                  >
                    {together ? <Link2 aria-hidden="true" /> : <Link2Off aria-hidden="true" />}
                  </button>
                </Tooltip>
              )}
            </div>
          )}
          {detailProblem ? (
            <p className="style-custom-hint">{detailProblem} Remove it to go on.</p>
          ) : (
            axisFields(detail.layer, detail.key, detail.name)
          )}
        </div>
      )}
    </div>
  );
}

/**
 * One axis, on one line (#6844): its name, which drags it sideways, the text it holds, then a slider over the range its
 * unit suits. The slider moves the number and keeps the unit; it is off while the text is something it cannot read
 * (calc(), var()), which can still be typed and takes the line's room. Text it cannot take stays, with the reason.
 */
function AxisField({
  name,
  label,
  value,
  blank,
  grammar,
  ranges,
  draft,
  describedBy,
  onDrag,
  onDragEnd,
  busy,
  onCommit
}: {
  name: string;
  label: string;
  value: string;
  /** What an empty field means, shown in it (a perspective of none): the slider reads it as zero. */
  blank?: string;
  grammar: AxisGrammar;
  /** The slider's reach by unit, where the layer's kind wants other than its grammar's (a skew). */
  ranges?: Record<string, { min: number; max: number; step: number }>;
  draft: boolean;
  describedBy?: string;
  onDrag: (text: string) => void;
  /** `commit`: false calls the drag off. */
  onDragEnd: (commit: boolean) => void;
  /** Whether a save of the stack is on its way: its text is not dragged until it is answered. */
  busy?: () => boolean;
  onCommit: (text: string) => unknown;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  const sliding = useRef(false);
  // The pointer holding the slider: its release is heard wherever it is let go, and the window losing focus calls the
  // drag off (a release in another app never comes back here).
  const held = useRef<(() => void) | null>(null);
  // A drag called off with Escape while the pointer still holds the slider: moving on does not start it again, until
  // that pointer lets go.
  const dropped = useRef(false);
  const read = value === '' && blank !== undefined ? NEUTRAL[grammar] : value;
  const reading = sliderReading(read, grammar);
  const range = reading ? ((ranges ?? SLIDER[grammar])[reading.unit] ?? null) : null;
  // The text, or the axis's name, dragged sideways (#5204): the same drag as the slider's, reaching past its ends. A
  // stack arriving from elsewhere ends it as it ends the slider's (TransformControl), or a press not yet moved.
  const scrub = useScrub({
    source: value,
    showsDrag: true,
    read: (text) => (busy?.() ? null : axisScrub(text === '' && blank !== undefined ? NEUTRAL[grammar] : text, grammar)),
    onMove: onDrag,
    onEnd: (text) => {
      if (text !== null) onDrag(text);
      onDragEnd(text !== null);
    }
  });
  const end = (commit: boolean) => {
    if (!sliding.current) return;
    sliding.current = false;
    onDragEnd(commit);
  };
  const ending = useRef(end);
  ending.current = end;
  // A slider taken away while held (its layer replaced by a stack from elsewhere) calls its drag off: its release
  // would never come.
  useEffect(
    () => () => {
      held.current?.();
      ending.current(false);
    },
    []
  );
  const hold = (down: React.PointerEvent) => {
    held.current?.();
    // Only the pointer that took hold lets go: another tapping elsewhere does not.
    dropped.current = false;
    const up = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      held.current?.();
      dropped.current = false;
      ending.current(e.type === 'pointerup');
    };
    const lost = () => {
      held.current?.();
      dropped.current = false;
      ending.current(false);
    };
    const go = () => {
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('blur', lost);
      held.current = null;
    };
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', lost);
    held.current = go;
  };
  const at = reading && range ? Math.min(range.max, Math.max(range.min, reading.n)) : 0;
  // The rail fills between where the axis does nothing (0, or 1 for a scale) and its value, so an axis at rest shows
  // no fill and a turn either way shows which way and how far.
  const place = (n: number) => (range ? (Math.min(range.max, Math.max(range.min, n)) - range.min) / (range.max - range.min) : 0);
  const rest = place(Number(NEUTRAL[grammar].replace(/[a-z]+$/, '')));
  return (
    <div className={`style-transform-axis${reading && range ? '' : ' is-expression'}`}>
      <label className="style-piece" {...scrub}>
        <span className="style-piece-name" data-scrub-name="">
          {name}
        </span>
        <DraftInput
          className={`input sm style-input${draft ? ' is-inherited' : ' is-set'}`}
          value={value}
          placeholder={blank}
          ariaLabel={label}
          check={(t) => (readAxis(t, grammar) !== null ? null : { message: AXIS_WANTS[grammar] })}
          onProblem={(p) => setProblem(p?.message ?? null)}
          onCommit={(t) => {
            const next = readAxis(t, grammar);
            if (next === null) return false;
            onCommit(next);
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={[problem ? problemId : undefined, describedBy].filter(Boolean).join(' ') || undefined}
        />
      </label>
      <Tooltip label="The slider reads plain numbers only: change this one in its text." silent={!!reading}>
        <span className="style-transform-range-tip">
          <input
            type="range"
            aria-label={`${label} slider`}
            aria-describedby={describedBy}
            // Off, not hidden, for an expression: the text beside it says what it is, and stays editable.
            disabled={!reading || !range}
            min={range?.min ?? 0}
            max={range?.max ?? 1}
            step={range?.step ?? 1}
            value={at}
            // Where the drawn rail's fill starts and ends, from 0 to 1 along it, and where it rests (StyleControls.css):
            // marked when it is inside the rail, so a turn either way reads as one even while the thumb hides the fill.
            className={`style-transform-range${rest > 0 && rest < 1 ? ' has-rest' : ''}`}
            style={{ '--lo': Math.min(rest, place(at)), '--hi': Math.max(rest, place(at)), '--rest': rest } as CSSProperties}
            // The value as the text holds it, to its last decimal: not rounded to the slider's step.
            aria-valuetext={reading ? `${reading.n}${reading.unit}` : value}
            onChange={(e) => {
              if (dropped.current) return;
              const next = sliderText(read, grammar, Number(e.target.value));
              if (next === null) return;
              sliding.current = true;
              onDrag(next);
            }}
            onPointerDown={hold}
            // A key let go during a pointer's drag (a modifier) does not end it.
            onKeyUp={(e) => held.current || end(e.key !== 'Escape')}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || !sliding.current) return;
              // Escape calls the drag off, and goes no further (not closing the panel around it).
              e.stopPropagation();
              if (held.current) dropped.current = true;
              end(false);
            }}
            // Leaving the slider saves where it is, unless the window is what lost focus.
            onBlur={() => end(document.hasFocus())}
          />
        </span>
      </Tooltip>
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem} <span className="field-saved">Not saved.</span>
        </div>
      )}
    </div>
  );
}
