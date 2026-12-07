import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, X } from 'lucide-react';
import type { FilterLayer, FilterValue, StyleValue, TokenDef } from '@shared/types';
import {
  FILTER_FACTORS,
  FILTER_KINDS,
  FILTER_NAMES,
  MAX_FILTER_LAYERS,
  MAX_HUE_ROTATION,
  canonicalFilter,
  filterLayerError,
  isFilterValue,
  startingFilterLayer,
  type FilterKind
} from '@shared/filters';
import { isStrictColor } from '@shared/styles';
import { DraftInput } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { PartColor, PartLength } from './StyleParts';

type Patch = Partial<{ amount: string | number; x: string; y: string; blur: string; color: string; hidden: boolean }>;

/**
 * The layers of a `filter` value (#4522): add, change, reorder, hide and remove, each change saving the whole list. A
 * size or state with no list of its own shows the one showing through, and its first change saves a list of its own.
 */
export function FilterControl({
  label,
  value,
  under,
  underText,
  colors,
  paint,
  describedBy,
  onSet
}: {
  label: string;
  value: StyleValue | undefined;
  /** What shows through where nothing is set here. */
  under: StyleValue | undefined;
  underText: string;
  /** The site's colours. */
  colors: TokenDef[];
  /** The colour a site colour paints now. */
  paint: (tokenId: string) => string;
  describedBy?: string;
  onSet: (v: StyleValue | null) => unknown;
}) {
  // What was sent and has not come back as the saved value yet, oldest first: the next change is made to the newest,
  // so two made before the first save lands both hold.
  const saved = value === undefined ? '' : JSON.stringify(value);
  const sent = useRef<string[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    const at = sent.current.indexOf(saved);
    // A value never sent from here (a reset, an undo, another edit) replaces everything on its way.
    sent.current = at < 0 ? [] : sent.current.slice(at + 1);
    setPending(sent.current.at(-1) ?? null);
  }, [saved]);

  const shown: unknown = pending !== null ? JSON.parse(pending) : (value ?? under);
  const layers = isFilterValue(shown) ? shown.layers : [];
  const latest = useRef(layers);
  latest.current = layers;
  const draft = value === undefined && pending === null;

  // A key per layer, moved with it, so what is being typed in one stays with it through a reorder or a removal.
  const keys = useRef<number[]>([]);
  const nextKey = useRef(0);
  while (keys.current.length < layers.length) keys.current.push(nextKey.current++);
  keys.current.length = layers.length;

  const root = useRef<HTMLDivElement>(null);
  const focus = (selector: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(selector)?.focus());
  const id = useId();

  const save = (next: FilterLayer[]) => {
    latest.current = next;
    // Nothing left and nothing beneath: the rule goes. Over a list showing through, an empty one turns it off.
    if (!next.length && under === undefined) {
      sent.current = [];
      setPending(null);
      return onSet(null);
    }
    const list: FilterValue = canonicalFilter({ layers: next });
    const text = JSON.stringify(list);
    sent.current.push(text);
    setPending(text);
    const refused = () => {
      const at = sent.current.indexOf(text);
      if (at < 0) return;
      sent.current.splice(at, 1);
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
    const next = { ...layer, ...patch } as FilterLayer;
    // A layer a hand-edited document holds wrong is only ever removed, never saved on.
    if (filterLayerError(next, isStrictColor)) return false;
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
    save(next);
    focus(`[data-layer="${key}"] [data-move="${by < 0 ? 'up' : 'down'}"]`);
  };
  const remove = (key: number) => {
    const at = keys.current.indexOf(key);
    if (at < 0) return;
    const next = latest.current.filter((_, i) => i !== at);
    keys.current.splice(at, 1);
    const after = keys.current[Math.min(at, keys.current.length - 1)];
    save(next);
    focus(after === undefined ? '[data-filter-add]' : `[data-layer="${after}"] [data-remove]`);
  };

  // A colour picked whose save is still waiting for the one before it (see ColorPick).
  const picked = useRef<string | null>(null);

  const fields = (layer: FilterLayer, key: number, name: string) => {
    if (layer.kind === 'drop-shadow') {
      const part = (p: 'x' | 'y' | 'blur', words: string, negative: boolean) => (
        <PartLength
          name={words}
          ariaLabel={`${name} ${p === 'blur' ? 'blur' : `${p} offset`}`}
          value={layer[p]}
          negative={negative}
          draft={draft}
          autoFocus={false}
          describedBy={describedBy}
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
            onPreview={(next) => {
              picked.current = next;
            }}
            onPick={(next) => {
              if (picked.current !== next) return false;
              picked.current = null;
              return change(key, { color: next });
            }}
            onChoose={(next) => {
              picked.current = null;
              return change(key, { color: next });
            }}
          />
        </div>
      );
    }
    return <Amount layer={layer} name={name} draft={draft} describedBy={describedBy} onCommit={(amount) => change(key, { amount })} />;
  };

  return (
    <div className="style-filter" ref={root} role="group" aria-label={`${label} layers`} aria-describedby={describedBy}>
      {value !== undefined && !layers.length && <p className="style-custom-hint">No filter here, whatever shows through.</p>}
      {draft && underText && layers.length > 0 && (
        <p className="style-custom-hint">Showing the list from elsewhere. A change here saves a list of its own.</p>
      )}
      {layers.length > 0 && (
        <ol>
          {layers.map((layer, i) => {
            const key = keys.current[i];
            const known = !!layer && (FILTER_KINDS as readonly string[]).includes(layer.kind);
            const kind = known ? FILTER_NAMES[layer.kind] : 'Unknown filter';
            // Two of a kind are told apart by their place.
            const name = layers.filter((l) => l?.kind === layer?.kind).length > 1 ? `${kind} ${i + 1}` : kind;
            return (
              <li className={`style-filter-layer${layer?.hidden ? ' is-hidden' : ''}`} key={key} data-layer={key}>
                <div className="style-filter-head">
                  <span className="style-filter-name" id={`${id}-${key}`}>
                    {kind}
                  </span>
                  {known && (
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
                {known && fields(layer, key, name)}
              </li>
            );
          })}
        </ol>
      )}
      <select
        className={`select sm style-select${value === undefined ? ' is-inherited' : ' is-set'}`}
        aria-label={`Add to ${label.toLowerCase()}`}
        data-filter-add
        value=""
        disabled={layers.length >= MAX_FILTER_LAYERS}
        onChange={(e) => {
          if (e.target.value) save([...latest.current, startingFilterLayer(e.target.value as FilterKind)]);
        }}
      >
        <option value="">{layers.length >= MAX_FILTER_LAYERS ? `At most ${MAX_FILTER_LAYERS} filters` : 'Add a filter…'}</option>
        {FILTER_KINDS.map((k) => (
          <option key={k} value={k}>
            {FILTER_NAMES[k]}
          </option>
        ))}
      </select>
    </div>
  );
}

/** One layer's amount as it is typed: a percentage, degrees or a length. Text it cannot take stays, with the reason. */
function Amount({
  layer,
  name,
  draft,
  describedBy,
  onCommit
}: {
  layer: Exclude<FilterLayer, { kind: 'drop-shadow' }>;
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
          <span className="focus-unit" aria-hidden="true">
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
