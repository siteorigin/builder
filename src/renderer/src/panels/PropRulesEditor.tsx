/**
 * The condition builder for one property (#4531): its rules, each showing, hiding or requiring the field while another
 * property or a variant axis has a value, and for a setting (a yes/no, a choice or a number) its conditional defaults,
 * each the value a placement without one of its own shows while its condition holds. A managed design's Properties
 * (ContractControls) and a code component's property schema (PropSchemaEditor) both use it: each turns what it reports
 * into its own edit.
 */
import { useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { ComponentDefinition, ConditionalDefault, PropCondition, PropRule, PropRuleEffect, PropSchema } from '@shared/types';
import { CONDITIONAL_DEFAULT_TYPES, MAX_PROP_RULES, conditionKey, ruleSources, sourceCondition, type RuleSource } from '@shared/prop-rules';
import { Tooltip } from '../components/Tooltip';
import './PropRulesEditor.css';

type Def = Pick<ComponentDefinition, 'properties' | 'variantAxes'>;

/** What the builder changes of a property: its rules and conditional defaults, an empty list for none. */
export interface PropRulesPatch {
  rules?: PropRule[];
  conditionalDefaults?: ConditionalDefault[];
}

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

/** A condition that tests what `src` is set to first. */
const firstCondition = (src: RuleSource): PropCondition => sourceCondition(src, src.values[0].value);

/** The default a new conditional default starts with: the property's own. */
const startValue = (schema: PropSchema): ConditionalDefault['value'] =>
  schema.type === 'enum' || schema.type === 'boolean' || schema.type === 'number' ? schema.default : '';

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
  onChange
}: {
  schema: PropSchema;
  value: ConditionalDefault['value'];
  readOnly?: boolean;
  label: string;
  onChange: (value: ConditionalDefault['value']) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  if (schema.type === 'number') {
    const shown = text ?? String(value);
    const n = Number(shown);
    const bad = shown.trim() === '' || !Number.isFinite(n);
    return (
      <input
        type="number"
        className="input sm prop-rule-number"
        aria-label={label}
        aria-invalid={bad || undefined}
        readOnly={readOnly}
        value={shown}
        min={schema.min}
        max={schema.max}
        step={schema.step}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text === null) return;
          setText(null);
          if (!bad && n !== value) onChange(n);
        }}
      />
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
  onChange
}: {
  /** The component as the builder reads it: its properties (this one's siblings) and variant axes. */
  def: Def;
  prop: string;
  schema: PropSchema;
  /** What is wrong with this property's rules now, each said under them. */
  problems?: string[];
  readOnly?: boolean;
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
  const setDefault = (i: number, d: ConditionalDefault) => onChange({ conditionalDefaults: defaults.map((x, j) => (j === i ? d : x)) });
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
      {!readOnly && sources.length > 0 && ruleEffects.length > 0 && rules.length < MAX_PROP_RULES && (
        <button
          type="button"
          className="btn btn-sm btn-ghost prop-rule-add"
          onClick={() => onChange({ rules: [...rules, { effect: ruleEffects[0][0], when: firstCondition(sources[0]) }] })}
        >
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
                <li key={i} className="prop-rule">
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
                    onChange={(value) => setDefault(i, { ...d, value })}
                  />
                  {!readOnly && (
                    <Tooltip label="Remove default">
                      <button
                        type="button"
                        className="icon-btn md prop-rule-remove"
                        aria-label={`Remove default ${i + 1} of ${name}`}
                        onClick={() => onChange({ conditionalDefaults: defaults.filter((_, j) => j !== i) })}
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
          {!readOnly && sources.length > 0 && defaults.length < MAX_PROP_RULES && (
            <button
              type="button"
              className="btn btn-sm btn-ghost prop-rule-add"
              onClick={() =>
                onChange({ conditionalDefaults: [...defaults, { when: firstCondition(sources[0]), value: startValue(schema) }] })
              }
            >
              <Plus aria-hidden="true" /> Add default
            </button>
          )}
        </>
      )}
      {problems.length > 0 && (
        <ul className="prop-rule-problems field-error" role="alert">
          {problems.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
