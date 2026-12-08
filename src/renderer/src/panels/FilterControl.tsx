import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, X } from 'lucide-react';
import type { FilterLayer, StyleValue, TextShadowLayer, TokenDef } from '@shared/types';
import {
  FILTER_FACTORS,
  FILTER_KINDS,
  FILTER_NAMES,
  MAX_FILTER_LAYERS,
  MAX_HUE_ROTATION,
  canonicalFilter,
  filterError,
  filterLayerError,
  isFilterValue,
  startingFilterLayer,
  type FilterKind
} from '@shared/filters';
import {
  MAX_TEXT_SHADOWS,
  canonicalTextShadow,
  isTextShadowValue,
  startingTextShadow,
  textShadowError,
  textShadowLayerError
} from '@shared/text-shadows';
import { isStrictColor } from '@shared/styles';
import { DraftInput } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { PartColor, PartLength } from './StyleParts';

type Patch = Partial<{ amount: string | number; x: string; y: string; blur: string; color: string; hidden: boolean }>;

interface ListProps {
  label: string;
  value: StyleValue | undefined;
  /** What shows through where nothing is set here. */
  under: StyleValue | undefined;
  underText: string;
  /**
   * Removing the last layer removes the rule: only for the resting rule of all sizes with nothing beneath it. Any
   * other size or state keeps an empty list, so nothing from elsewhere comes back.
   */
  clears: boolean;
  /** The site's colours. */
  colors: TokenDef[];
  /** The colour a site colour paints now. */
  paint: (tokenId: string) => string;
  describedBy?: string;
  onSet: (v: StyleValue | null) => unknown;
}

type Layer = FilterLayer | TextShadowLayer;
type Shadow = TextShadowLayer;

/** What a list of layers holds and how it is read and written: filters, or text shadows. */
interface ListKind {
  read: (v: unknown) => Layer[] | null;
  /** The value saving these layers writes: tidied, except a layer a hand-edited document holds wrong, left to be refused. */
  write: (layers: Layer[]) => StyleValue;
  layerError: (layer: Layer) => string | null;
  /** A layer's heading. */
  title: (layer: Layer) => string;
  /** Whether it is an offset shadow, with X, Y, blur and colour, rather than one amount. */
  isShadow: (layer: Layer) => layer is Layer & Shadow;
  max: number;
  /** Said where the list is set and empty. */
  none: string;
}

const FILTERS: ListKind = {
  read: (v) => (isFilterValue(v) ? v.layers : null),
  write: (layers) => {
    const list = { layers: layers as FilterLayer[] };
    return filterError(list, isStrictColor) ? list : canonicalFilter(list);
  },
  layerError: (l) => filterLayerError(l, isStrictColor),
  title: (l) => {
    const kind = (l as { kind?: unknown } | null)?.kind;
    return typeof kind === 'string' && Object.hasOwn(FILTER_NAMES, kind) ? FILTER_NAMES[kind as FilterKind] : 'Unknown filter';
  },
  isShadow: (l): l is Layer & Shadow => (l as { kind?: unknown }).kind === 'drop-shadow',
  max: MAX_FILTER_LAYERS,
  none: 'No filter here, whatever shows through.'
};

const TEXT_SHADOWS: ListKind = {
  read: (v) => (isTextShadowValue(v) ? v.shadows : null),
  write: (layers) => {
    const list = { shadows: layers as Shadow[] };
    return textShadowError(list, isStrictColor) ? list : canonicalTextShadow(list);
  },
  layerError: (l) => textShadowLayerError(l, isStrictColor),
  title: () => 'Shadow',
  isShadow: (_l): _l is Layer & Shadow => true,
  max: MAX_TEXT_SHADOWS,
  none: 'No text shadow here, whatever shows through.'
};

/** The layers of a `filter` value (#4522). */
export function FilterControl(props: ListProps) {
  return (
    <LayerList
      {...props}
      list={FILTERS}
      adder={(full, add) => (
        <select
          className={`select sm style-select${props.value === undefined ? ' is-inherited' : ' is-set'}`}
          aria-label={`Add to ${props.label.toLowerCase()}`}
          data-filter-add
          value=""
          disabled={full}
          onChange={(e) => {
            if (e.target.value) add(startingFilterLayer(e.target.value as FilterKind));
          }}
        >
          <option value="">{full ? `At most ${MAX_FILTER_LAYERS} filters` : 'Add a filter…'}</option>
          {FILTER_KINDS.map((k) => (
            <option key={k} value={k}>
              {FILTER_NAMES[k]}
            </option>
          ))}
        </select>
      )}
    />
  );
}

/** The shadows of a `textShadow` value (#4525), the first on top. */
export function TextShadowControl(props: ListProps) {
  return (
    <LayerList
      {...props}
      list={TEXT_SHADOWS}
      adder={(full, add) => (
        <button
          type="button"
          className="btn sm"
          aria-label={`Add to ${props.label.toLowerCase()}`}
          data-filter-add
          disabled={full}
          onClick={() => add(startingTextShadow())}
        >
          {full ? `At most ${MAX_TEXT_SHADOWS} shadows` : 'Add a shadow'}
        </button>
      )}
    />
  );
}

/**
 * A list of layers: add, change, reorder, hide and remove, each change saving the whole list. A size or state with no
 * list of its own shows the one showing through, and its first change saves a list of its own.
 */
function LayerList({
  label,
  value,
  under,
  underText,
  clears,
  colors,
  paint,
  describedBy,
  onSet,
  list: kinds,
  adder
}: ListProps & { list: ListKind; adder: (full: boolean, add: (layer: Layer) => void) => ReactNode }) {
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
  const layers = kinds.read(shown) ?? [];
  const latest = useRef(layers);
  latest.current = layers;
  const draft = pending === null ? value === undefined : pending === '';

  while (keys.current.length < layers.length) keys.current.push(nextKey.current++);
  keys.current.length = layers.length;

  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const focus = (selector: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(selector)?.focus());

  // Colours picked whose saves are still waiting for the one before them (see ColorPick), by layer: any change made
  // meanwhile takes them along, so none is written over or lost.
  const picked = useRef(new Map<number, string>());

  // `restructured`: layers were added, moved or removed, so a refusal leaves no layer's key known to be its own.
  const save = (changed: Layer[], restructured = false) => {
    const next = changed.map((l, i) => {
      const color = picked.current.get(keys.current[i]);
      return color !== undefined && kinds.isShadow(l) ? { ...l, color } : l;
    });
    picked.current.clear();
    latest.current = next;
    const list: StyleValue | null = !next.length && clears ? null : kinds.write(next);
    const text = list ? JSON.stringify(list) : '';
    sent.current.push(text);
    setPending(text);
    const refused = () => {
      const at = sent.current.indexOf(text);
      if (at < 0) return;
      sent.current.splice(at, 1);
      if (restructured) keys.current = [];
      setPending(sent.current.at(-1) ?? null);
    };
    const result = onSet(list);
    void Promise.resolve(result).then((r) => (r === null || r === false ? refused() : undefined), refused);
    return result;
  };

  // By key, read when the change is made: a field can commit after its layer has moved or gone.
  const change = (key: number, patch: Patch) => {
    const at = keys.current.indexOf(key);
    const layer = latest.current[at];
    if (!layer) return;
    const next = { ...layer, ...patch } as Layer;
    // A layer a hand-edited document holds wrong is only ever removed, never saved on.
    if (kinds.layerError(next)) return false;
    if (JSON.stringify(next) === JSON.stringify(layer)) return;
    return save(latest.current.map((l, i) => (i === at ? next : l)));
  };
  const move = (key: number, by: -1 | 1) => {
    const at = keys.current.indexOf(key);
    const to = at + by;
    if (at < 0 || to < 0 || to >= latest.current.length) return;
    const next = [...latest.current];
    [next[at], next[to]] = [next[to], next[at]];
    [keys.current[at], keys.current[to]] = [keys.current[to], keys.current[at]];
    save(next, true);
    focus(`[data-layer="${key}"] [data-move="${by < 0 ? 'up' : 'down'}"]`);
  };
  const remove = (key: number) => {
    const at = keys.current.indexOf(key);
    if (at < 0) return;
    const next = latest.current.filter((_, i) => i !== at);
    keys.current.splice(at, 1);
    const after = keys.current[Math.min(at, keys.current.length - 1)];
    save(next, true);
    focus(after === undefined ? '[data-filter-add]' : `[data-layer="${after}"] [data-remove]`);
  };

  const fields = (layer: Layer, key: number, name: string) => {
    if (kinds.isShadow(layer)) {
      const part = (p: 'x' | 'y' | 'blur', words: string, negative: boolean) => (
        <PartLength
          name={words}
          ariaLabel={`${name} ${p === 'blur' ? 'blur' : `${p} offset`}`}
          value={layer[p]}
          negative={negative}
          draft={draft}
          autoFocus={false}
          describedBy={describedBy}
          refusal={(next) => kinds.layerError({ ...layer, [p]: next } as Layer)}
          onCommit={(next) => change(key, { [p]: next })}
        />
      );
      return (
        <div className="style-pieces">
          {part('x', 'X', true)}
          {part('y', 'Y', true)}
          {part('blur', 'Blur', false)}
          <PartColor
            label={name}
            written={layer.color}
            colors={colors}
            paint={paint}
            draft={draft}
            describedBy={describedBy}
            // The strict grammar, so a colour the layer cannot hold is refused in the picker, with the reason.
            propId="outlineColor"
            onPreview={(next) => {
              // Only a colour the layer can hold is ever taken along by another change.
              if (isStrictColor(next)) picked.current.set(key, next);
              else picked.current.delete(key);
            }}
            // False for a pick another change has already taken along, or replaced.
            onPick={(next) => (picked.current.get(key) === next ? change(key, { color: next }) : false)}
            onChoose={(next) => {
              picked.current.delete(key);
              return change(key, { color: next });
            }}
          />
        </div>
      );
    }
    return (
      <Amount
        layer={layer as AmountLayer}
        name={name}
        draft={draft}
        describedBy={describedBy}
        onCommit={(amount) => change(key, { amount })}
      />
    );
  };

  return (
    <div className="style-filter" ref={root} role="group" aria-label={`${label} layers`} aria-describedby={describedBy}>
      {value !== undefined && !layers.length && <p className="style-custom-hint">{kinds.none}</p>}
      {draft && underText && layers.length > 0 && (
        <p className="style-custom-hint">Showing the list from elsewhere. A change here saves a list of its own.</p>
      )}
      {layers.length > 0 && (
        <ol>
          {layers.map((layer, i) => {
            const key = keys.current[i];
            const problem = kinds.layerError(layer);
            const kind = kinds.title(layer);
            // Two of a kind are told apart by their place.
            const name = layers.filter((l) => kinds.title(l) === kind).length > 1 ? `${kind} ${i + 1}` : kind;
            return (
              <li className={`style-filter-layer${layer?.hidden ? ' is-hidden' : ''}`} key={key} data-layer={key}>
                <div className="style-filter-head">
                  <span className="style-filter-name" id={`${id}-${key}`}>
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
                {problem ? <p className="style-custom-hint">{problem} Remove it to go on.</p> : fields(layer, key, name)}
              </li>
            );
          })}
        </ol>
      )}
      {adder(layers.length >= kinds.max, (layer) => {
        const next = [...latest.current, layer];
        save(next, true);
        // A full list's control is disabled, so focus goes to the layer just added.
        if (next.length >= kinds.max) focus('li:last-child [data-remove]');
      })}
    </div>
  );
}

type AmountLayer = Exclude<FilterLayer, { kind: 'drop-shadow' }>;

/** One layer's amount as it is typed: a percentage, degrees or a length. Text it cannot take stays, with the reason. */
function Amount({
  layer,
  name,
  draft,
  describedBy,
  onCommit
}: {
  layer: AmountLayer;
  name: string;
  draft: boolean;
  describedBy?: string;
  onCommit: (amount: string | number) => unknown;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  const unit = layer.kind === 'blur' ? '' : layer.kind === 'hue-rotate' ? 'degrees' : '%';
  const read = (text: string): string | number | null => {
    const s = text.trim();
    const bare = /^-?(\d+(\.\d+)?|\.\d+)$/;
    let amount: string | number;
    if (layer.kind === 'blur') amount = bare.test(s) ? `${s}px` : s;
    else {
      const n = s.replace(layer.kind === 'hue-rotate' ? /\s*(deg|°)$/ : /\s*%$/, '');
      if (!bare.test(n)) return null;
      // Checked as typed, so rounding never brings an amount past its limit back inside it.
      if (layer.kind !== 'hue-rotate' && (Number(n) < 0 || Number(n) > FILTER_FACTORS[layer.kind].max * 100)) return null;
      amount = layer.kind === 'hue-rotate' ? Number(n) : Math.round(Number(n) * 10) / 1000;
    }
    return filterLayerError({ kind: layer.kind, amount }, isStrictColor) ? null : amount;
  };
  const wants =
    layer.kind === 'blur'
      ? 'Use a length such as 4px or 0.25rem, at most 64px.'
      : layer.kind === 'hue-rotate'
        ? `Use degrees from -${MAX_HUE_ROTATION} to ${MAX_HUE_ROTATION}.`
        : `Use a percentage from ${FILTER_FACTORS[layer.kind].min * 100} to ${FILTER_FACTORS[layer.kind].max * 100}.`;
  const written =
    typeof layer.amount === 'number'
      ? String(layer.kind === 'hue-rotate' ? layer.amount : Math.round(layer.amount * 1000) / 10)
      : String(layer.amount ?? '');
  return (
    <>
      <label className="style-piece">
        <span className="style-piece-name">{layer.kind === 'hue-rotate' ? 'Angle' : layer.kind === 'blur' ? 'Radius' : 'Amount'}</span>
        <DraftInput
          className={`input sm style-input${draft ? ' is-inherited' : ' is-set'}`}
          value={written}
          ariaLabel={`${name}${unit ? `, ${unit === '%' ? 'percent' : unit}` : ' radius'}`}
          check={(t) => (!t.trim() || read(t) !== null ? null : { message: wants })}
          onProblem={(p) => setProblem(p?.message ?? null)}
          onCommit={(t) => {
            const next = read(t);
            if (next === null) return false;
            onCommit(next);
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={[problem ? problemId : undefined, describedBy].filter(Boolean).join(' ') || undefined}
        />
        {unit && (
          <span className="style-filter-unit" aria-hidden="true">
            {unit === '%' ? '%' : '°'}
          </span>
        )}
      </label>
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem} <span className="field-saved">Not saved.</span>
        </div>
      )}
    </>
  );
}
