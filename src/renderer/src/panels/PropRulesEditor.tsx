/**
 * The condition builder for one property (#4531): its rules, each showing, hiding or requiring the field while another
 * property or a variant axis has a value, and for a setting (a yes/no, a choice or a number) its conditional defaults,
 * each the value a placement without one of its own shows while its condition holds. A managed design's Properties
 * (ContractControls) and a code component's property schema (PropSchemaEditor) both use it: each turns what it reports
 * into its own edit.
 */
import { useId, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { ComponentDefinition, ConditionalDefault, PropCondition, PropRule, PropRuleEffect, PropSchema } from '@shared/types';
import {
  CONDITIONAL_DEFAULT_TYPES,
  MAX_PROP_RULES,
  conditionKey,
  conditionalValueProblem,
  openSource,
  ruleSources,
  sourceCondition,
  type RuleSource
} from '@shared/prop-rules';
import { Tooltip } from '../components/Tooltip';
import { DraftInput } from '../components/ui';
import './PropRulesEditor.css';

type Def = Pick<ComponentDefinition, 'properties' | 'variantAxes'>;

/** What the builder changes of a property: its rules and conditional defaults, an empty list for none. */
export interface PropRulesPatch {
  rules?: PropRule[];
  conditionalDefaults?: ConditionalDefault[];
  /** With `refused` given: the text each number default holds that it can't take, by its place in the list. */
  refused?: RefusedDefaults;
}

/** Text typed for a number default that it can't take, and why, by the default's place in the list. */
export type RefusedDefaults = Record<number, { text: string; message: string }>;

const EFFECTS: Array<[PropRuleEffect, string]> = [
  ['show', 'Show only when'],
  ['hide', 'Hide when'],
  ['required', 'Require when']
];

/** A value as a select's option value: JSON, so true and "true" stay apart. */
const encode = (v: unknown) => JSON.stringify(v);
const decode = (v: string): string | boolean => JSON.parse(v) as string | boolean;

/** Types whose value is never empty, so a rule requiring them would ask nothing of a placement. */
const ALWAYS_SET = new Set(['boolean', 'number', 'token']);

/** A value as text that says the same whatever order its keys were written in (the engine stores them its own way). */
const canonical = (v: unknown) =>
  JSON.stringify(v, (_, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x
  );

/** A condition that tests what `src` is set to first. */
const firstCondition = (src: RuleSource): PropCondition => sourceCondition(src, src.values[0].value);

/** The default a new conditional default starts with: the property's own, else the first value it can take. */
function startValue(schema: PropSchema): ConditionalDefault['value'] {
  // Read loosely: a schema being edited may not have its default yet.
  const s = schema as { default?: unknown; options?: Array<{ value: string }>; min?: number; max?: number };
  if (schema.type === 'boolean') return typeof s.default === 'boolean' ? s.default : false;
  if (schema.type === 'enum') return typeof s.default === 'string' ? s.default : (s.options?.[0]?.value ?? '');
  if (schema.type === 'number') return typeof s.default === 'number' ? s.default : (s.min ?? Math.min(0, s.max ?? 0));
  return '';
}

/**
 * The selects of one condition: what it tests and the value it tests for. A condition naming something the component
 * no longer has shows it as it is, under its problem, until it is changed.
 */
function ConditionPicker({
  sources,
  when,
  readOnly,
  label,
  onChange
}: {
  sources: RuleSource[];
  when: PropCondition;
  readOnly?: boolean;
  label: string;
  onChange: (when: PropCondition) => void;
}) {
  const key = conditionKey(when);
  const src = sources.find((s) => s.key === key);
  const name = 'axis' in when ? when.axis : when.prop;
  const values = src?.values ?? [];
  const known = values.some((v) => v.value === when.equals);
  return (
    <>
      <select
        className="select sm prop-rule-source"
        aria-label={`What ${label} tests`}
        disabled={readOnly}
        value={key}
        onChange={(e) => {
          const next = sources.find((s) => s.key === e.target.value);
          if (next) onChange(firstCondition(next));
        }}
      >
        {!src && <option value={key}>{name} (missing)</option>}
        {sources.map((s) => (
          <option key={s.key} value={s.key}>
            {s.kind === 'axis' ? `${s.label} (variant)` : s.label}
          </option>
        ))}
      </select>
      <span className="prop-rule-word">is</span>
      <select
        className="select sm prop-rule-value"
        aria-label={`Value ${label} tests for`}
        disabled={readOnly}
        value={encode(when.equals)}
        onChange={(e) => src && onChange(sourceCondition(src, decode(e.target.value)))}
      >
        {!known && <option value={encode(when.equals)}>{String(when.equals)} (missing)</option>}
        {values.map((v) => (
          <option key={encode(v.value)} value={encode(v.value)}>
            {v.label}
          </option>
        ))}
      </select>
    </>
  );
}

/** The value a conditional default gives: one of a choice's options, on or off, or a number. */
function DefaultValue({
  schema,
  value,
  readOnly,
  label,
  refused,
  onRefuse,
  onTyping,
  onChange
}: {
  schema: PropSchema;
  value: ConditionalDefault['value'];
  readOnly?: boolean;
  label: string;
  /** With `onRefuse`: the text this default holds that it can't take, kept by the host rather than the field. */
  refused?: { text: string; message: string };
  onRefuse?: (draft: { text: string; message: string }) => void;
  onTyping?: (typing: boolean) => void;
  onChange: (value: ConditionalDefault['value']) => void;
}) {
  const [own, setOwn] = useState<string | null>(null);
  const errorId = useId();
  if (schema.type === 'number') {
    // A number is typed as text: one the property can't take stays as typed, with why, until it is corrected. A host
    // that keeps it (a schema saved as a whole) holds saving while it is there; otherwise the field keeps it.
    const check = (text: string) => {
      const n = Number(text);
      const why = text.trim() === '' ? 'its value must be a number' : conditionalValueProblem(schema, n);
      return why ? { message: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } : null;
    };
    const problem = onRefuse ? (refused?.message ?? null) : own;
    return (
      <span className="prop-rule-number-field">
        <DraftInput
          className="input sm prop-rule-number"
          ariaLabel={label}
          readOnly={readOnly}
          value={onRefuse ? (refused?.text ?? String(value)) : String(value)}
          {...(onRefuse ? {} : { check, onProblem: (p: { message: string } | null) => setOwn(p?.message ?? null) })}
          onDirty={(dirty) => onTyping?.(dirty)}
          onCommit={(text) => {
            const why = onRefuse ? check(text) : null;
            if (why) return onRefuse!({ text, message: why.message });
            const n = Number(text);
            if (n !== value || refused) onChange(n);
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? errorId : undefined}
        />
        {problem && (
          <span className="field-error prop-rule-number-error" id={errorId}>
            {problem}
          </span>
        )}
      </span>
    );
  }
  const options: Array<{ value: string | boolean; label: string }> =
    schema.type === 'boolean'
      ? [
          { value: true, label: 'On' },
          { value: false, label: 'Off' }
        ]
      : schema.type === 'enum'
        ? schema.options.map((o) => ({ value: o.value, label: o.label || o.value }))
        : [];
  return (
    <select
      className="select sm prop-rule-value"
      aria-label={label}
      disabled={readOnly}
      value={encode(value)}
      onChange={(e) => onChange(decode(e.target.value))}
    >
      {!options.some((o) => o.value === value) && <option value={encode(value)}>{String(value)} (missing)</option>}
      {options.map((o) => (
        <option key={encode(o.value)} value={encode(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function PropRulesEditor({
  def,
  prop,
  schema,
  problems = [],
  readOnly,
  refused,
  onTyping,
  onChange
}: {
  /** The component as the builder reads it: its properties (this one's siblings) and variant axes. */
  def: Def;
  prop: string;
  schema: PropSchema;
  /** What is wrong with this property's rules now, each said under them. */
  problems?: string[];
  readOnly?: boolean;
  /**
   * For a host that saves the schema as a whole and holds saving on what it can't take: the text its number defaults
   * hold that they can't take. Each change then says what they hold after it (`refused` in the patch).
   */
  refused?: RefusedDefaults;
  /** Whether a number is being typed and not yet taken, for a host that holds saving until it is. */
  onTyping?: (typing: boolean) => void;
  onChange: (patch: PropRulesPatch) => void;
}) {
  const id = useId();
  const sources = ruleSources(def, prop);
  const rules = Array.isArray(schema.rules) ? schema.rules : [];
  const defaults = Array.isArray(schema.conditionalDefaults) ? schema.conditionalDefaults : [];
  const takesDefaults = (CONDITIONAL_DEFAULT_TYPES as readonly string[]).includes(schema.type);
  // One every placement must fill in is always shown, and already required: it takes no rule until that is off.
  const ruleEffects = EFFECTS.filter(([effect]) =>
    effect === 'required' ? !schema.required && !ALWAYS_SET.has(schema.type) : !schema.required
  );
  const name = schema.label || prop;
  const setRule = (i: number, rule: PropRule) => onChange({ rules: rules.map((r, j) => (j === i ? rule : r)) });
  // Refused text stays with its default: taken away when the default takes a value, and moved up when one above goes.
  const keeping = refused !== undefined;
  const refusedWithout = (i: number, shift: boolean): RefusedDefaults =>
    Object.fromEntries(
      Object.entries(refused ?? {}).flatMap(([k, d]) => (Number(k) === i ? [] : [[shift && Number(k) > i ? Number(k) - 1 : Number(k), d]]))
    );
  const setDefault = (i: number, d: ConditionalDefault, taken = false) =>
    onChange({
      conditionalDefaults: defaults.map((x, j) => (j === i ? d : x)),
      ...(keeping && taken && refused?.[i] ? { refused: refusedWithout(i, false) } : {})
    });
  // Each default keeps its field (and what is typed there) by a key of its own. An Add or Remove made here moves the
  // keys once the list is exactly the one it asked for; a list that changes length any other way (an Undo, a refused
  // removal followed by something else) is drawn anew, so no field keeps what was typed in another's place.
  const keyed = useRef<{ keys: number[]; next: number; shown: string | null; change: { expect: string; keys: number[] } | null }>({
    keys: [],
    next: 0,
    shown: null,
    change: null
  }).current;
  const shownNow = canonical(defaults);
  if (shownNow !== keyed.shown) {
    if (keyed.change?.expect === shownNow) keyed.keys = keyed.change.keys;
    else if (keyed.keys.length !== defaults.length) keyed.keys = defaults.map(() => keyed.next++);
    keyed.change = null;
    keyed.shown = shownNow;
  }
  const changeDefaults = (next: ConditionalDefault[], keys: number[], refusedNext?: RefusedDefaults) => {
    keyed.change = { expect: canonical(next), keys };
    onChange({ conditionalDefaults: next, ...(keeping && refusedNext ? { refused: refusedNext } : {}) });
  };
  const removeDefault = (i: number) =>
    changeDefaults(
      defaults.filter((_, j) => j !== i),
      keyed.keys.filter((_, j) => j !== i),
      refusedWithout(i, true)
    );
  const addDefault = (src: RuleSource) => changeDefaults(newDefault(src).conditionalDefaults, [...keyed.keys, keyed.next++]);
  // A new rule or default tests the first source that leaves no circle (one reading this property itself would make
  // one), so it can be added and then pointed elsewhere.
  const newRule = (src: RuleSource) => ({ rules: [...rules, { effect: ruleEffects[0][0], when: firstCondition(src) }] });
  const newDefault = (src: RuleSource) => ({
    conditionalDefaults: [...defaults, { when: firstCondition(src), value: startValue(schema) }]
  });
  const at = { ...def, properties: { ...def.properties, [prop]: schema } };
  const ruleSource = ruleEffects.length ? openSource(at, prop, sources, newRule) : undefined;
  const defaultSource = takesDefaults ? openSource(at, prop, sources, newDefault) : undefined;
  if (!sources.length && !rules.length && !defaults.length)
    return (
      <p className="field-hint prop-rules-none">
        To show, hide or require {name} by what a placement chooses, give the component a variant, or a choice or yes/no property.
      </p>
    );
  return (
    <div className="prop-rules" role="group" aria-labelledby={`${id}-rules`}>
      <div className="field-label" id={`${id}-rules`}>
        Rules
      </div>
      {rules.length > 0 && (
        <ul className="prop-rule-list" aria-label={`Rules of ${name}`}>
          {rules.map((rule, i) => (
            <li key={i} className="prop-rule">
              <select
                className="select sm prop-rule-effect"
                aria-label={`What rule ${i + 1} of ${name} does`}
                disabled={readOnly}
                value={rule.effect}
                onChange={(e) => setRule(i, { ...rule, effect: e.target.value as PropRuleEffect })}
              >
                {!ruleEffects.some(([e]) => e === rule.effect) && (
                  <option value={rule.effect}>{EFFECTS.find(([e]) => e === rule.effect)?.[1] ?? rule.effect}</option>
                )}
                {ruleEffects.map(([effect, words]) => (
                  <option key={effect} value={effect}>
                    {words}
                  </option>
                ))}
              </select>
              <ConditionPicker
                sources={sources}
                when={rule.when}
                readOnly={readOnly}
                label={`rule ${i + 1} of ${name}`}
                onChange={(when) => setRule(i, { ...rule, when })}
              />
              {!readOnly && (
                <Tooltip label="Remove rule">
                  <button
                    type="button"
                    className="icon-btn md prop-rule-remove"
                    aria-label={`Remove rule ${i + 1} of ${name}`}
                    onClick={() => onChange({ rules: rules.filter((_, j) => j !== i) })}
                  >
                    <Trash2 />
                  </button>
                </Tooltip>
              )}
            </li>
          ))}
        </ul>
      )}
      {rules.length === 0 && <p className="field-hint prop-rules-none">Shown on every placement.</p>}
      {!readOnly && ruleSource && rules.length < MAX_PROP_RULES && (
        <button type="button" className="btn btn-sm btn-ghost prop-rule-add" onClick={() => onChange(newRule(ruleSource))}>
          <Plus aria-hidden="true" /> Add rule
        </button>
      )}
      {schema.required && <p className="field-hint">Required on every placement, so it always shows.</p>}
      {takesDefaults && (
        <>
          <div className="field-label" id={`${id}-defaults`}>
            Defaults by choice
          </div>
          {defaults.length > 0 && (
            <ul className="prop-rule-list" aria-labelledby={`${id}-defaults`}>
              {defaults.map((d, i) => (
                <li key={keyed.keys[i]} className="prop-rule">
                  <span className="prop-rule-word">When</span>
                  <ConditionPicker
                    sources={sources}
                    when={d.when}
                    readOnly={readOnly}
                    label={`default ${i + 1} of ${name}`}
                    onChange={(when) => setDefault(i, { ...d, when })}
                  />
                  <span className="prop-rule-word">start on</span>
                  <DefaultValue
                    schema={schema}
                    value={d.value}
                    readOnly={readOnly}
                    label={`Value of default ${i + 1} of ${name}`}
                    refused={refused?.[i]}
                    onRefuse={keeping ? (draft) => onChange({ refused: { ...refused, [i]: draft } }) : undefined}
                    onTyping={onTyping}
                    onChange={(value) => setDefault(i, { ...d, value }, true)}
                  />
                  {!readOnly && (
                    <Tooltip label="Remove default">
                      <button
                        type="button"
                        className="icon-btn md prop-rule-remove"
                        aria-label={`Remove default ${i + 1} of ${name}`}
                        onClick={() => removeDefault(i)}
                      >
                        <Trash2 />
                      </button>
                    </Tooltip>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="field-hint prop-rules-none">
            {defaults.length
              ? 'The first that holds is the default; otherwise the property’s own default.'
              : 'The same default on every placement.'}
          </p>
          {!readOnly && defaultSource && defaults.length < MAX_PROP_RULES && (
            <button type="button" className="btn btn-sm btn-ghost prop-rule-add" onClick={() => addDefault(defaultSource)}>
              <Plus aria-hidden="true" /> Add default
            </button>
          )}
        </>
      )}
      {problems.length > 0 && (
        <ul className="prop-rule-problems field-error" role="alert" tabIndex={-1}>
          {problems.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
