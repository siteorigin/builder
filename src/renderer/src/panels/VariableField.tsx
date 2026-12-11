/**
 * One variable a code component's part declares (shared/part-variables.ts), in the Inspector's Layout group: a slider
 * bounded as the part declares it, the number it is at, and the part's named values as quick choices. Set for the
 * size being edited, as any style is; with nothing set there it shows the value showing through, or the component's
 * default. Dragging the slider shows each value on the page before one save at its release.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { PartVariable, StyleValue } from '@shared/types';
import { snapVariable, variableStep, variableValueProblem } from '@shared/part-variables';
import { Tooltip } from '../components/Tooltip';

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The named value `value` is, if it is one of the variable's presets. */
export const presetOf = (spec: PartVariable, value: number | undefined) =>
  value === undefined ? undefined : spec.presets?.find((p) => Math.abs(p.value - value) < 1e-9);

export function VariableField({
  name,
  spec,
  value,
  under,
  underFrom,
  onSet,
  onPreview
}: {
  name: string;
  spec: PartVariable;
  /** What is set at the size being edited. */
  value: StyleValue | undefined;
  /** What shows through when nothing is set here (another size's, or All sizes'). */
  under: StyleValue | undefined;
  underFrom?: string;
  onSet: (value: number | null) => unknown;
  onPreview?: (value: number | null) => void;
}) {
  const id = useId();
  // Set here at all (Reset clears it), and set to a value the part takes, as the page writes it (liveVariables): one a
  // theme update put out of range, or a hand edit left malformed, shows nothing and the field says so.
  const stored = value !== undefined;
  const takes = (v: StyleValue | undefined): v is number => isNum(v) && variableValueProblem(spec, v) === null;
  const set = takes(value);
  const shown = set ? value : takes(under) ? under : spec.default;
  const [draft, setDraftState] = useState<number | null>(null);
  // Read by the key and pointer handlers as it is now, not as the last render saw it.
  const draftNow = useRef<number | null>(null);
  const setDraft = (n: number | null) => {
    draftNow.current = n;
    setDraftState(n);
  };
  const [typed, setTyped] = useState<string | null>(null);
  const previewing = useRef(false);
  /** Escape took back the slider's draft: the rest of that pointer gesture changes nothing. */
  const cancelled = useRef(false);
  const preview = useRef(onPreview);
  preview.current = onPreview;
  /** Takes back what the page shows of a draft. */
  const unshow = () => {
    if (!previewing.current) return;
    previewing.current = false;
    preview.current?.(null);
  };
  // A change saved elsewhere to what the field shows (Undo, the canvas's divider, the value showing through from
  // another size while none is set here) ends a draft, and so does leaving the field.
  useEffect(() => {
    unshow();
    setDraft(null);
    setTyped(null);
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => unshow(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const at = draft ?? shown;
  const preset = presetOf(spec, at);
  const step = variableStep(spec);
  const commit = (n: number | null) => {
    unshow();
    setDraft(null);
    if (n === null ? stored : !set || n !== value) void onSet(n);
  };
  /** Saves the slider's draft, if it has one. */
  const commitDraft = () => {
    if (draftNow.current !== null) commit(draftNow.current);
  };
  const fromText = (text: string) => {
    const n = Number(text.trim());
    setTyped(null);
    if (text.trim() === '' || !Number.isFinite(n)) return;
    commit(snapVariable(spec, n));
  };
  return (
    <div className="field style-variable" data-variable={name}>
      <div className="style-variable-head">
        <label className="field-label" htmlFor={`${id}-n`}>
          {spec.label}
        </label>
        {stored && (
          <Tooltip label={`Reset ${spec.label.toLowerCase()}`}>
            <button
              type="button"
              className="icon-btn style-variable-reset"
              aria-label={`Reset ${spec.label.toLowerCase()}`}
              onClick={() => commit(null)}
            >
              <RotateCcw aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      </div>
      <div className="style-variable-control">
        <input
          type="range"
          aria-label={spec.label}
          aria-valuetext={preset ? `${at}, ${preset.label}` : String(at)}
          min={spec.min}
          max={spec.max}
          step={step}
          value={at}
          onChange={(e) => {
            if (cancelled.current) return;
            const n = snapVariable(spec, Number(e.currentTarget.value));
            setDraft(n);
            if (onPreview) {
              previewing.current = true;
              onPreview(n);
            }
          }}
          onPointerDown={() => (cancelled.current = false)}
          onPointerUp={() => {
            if (cancelled.current) cancelled.current = false;
            else commitDraft();
          }}
          // Escape takes the draft back, page and all; any other key lets a keyboard change go as one save.
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return void (cancelled.current = false);
            if (draftNow.current === null) return;
            e.preventDefault();
            e.stopPropagation();
            cancelled.current = true;
            unshow();
            setDraft(null);
          }}
          onKeyUp={(e) => e.key !== 'Escape' && commitDraft()}
          onBlur={commitDraft}
        />
        <input
          id={`${id}-n`}
          className="style-variable-number"
          type="text"
          inputMode="decimal"
          aria-describedby={spec.description || !set ? `${id}-hint` : undefined}
          value={typed ?? String(at)}
          onChange={(e) => setTyped(e.currentTarget.value)}
          onBlur={(e) => typed !== null && fromText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') fromText(e.currentTarget.value);
            else if (e.key === 'Escape') setTyped(null);
          }}
        />
      </div>
      {!!spec.presets?.length && (
        <div className="style-variable-presets" role="group" aria-label={`${spec.label} presets`}>
          {spec.presets.map((p) => (
            <button
              key={p.value}
              type="button"
              className="btn btn-sm style-variable-preset"
              aria-pressed={preset === p}
              onClick={() => commit(p.value)}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
      {(spec.description || !set) && (
        <div className="field-hint" id={`${id}-hint`}>
          {[
            spec.description,
            stored && !set
              ? `${typeof value === 'number' ? value : 'What is set here'} is not a value it takes, so the page leaves it out`
              : '',
            !set ? (takes(under) ? (underFrom ?? 'From another size') : 'The component’s default') : ''
          ]
            .filter(Boolean)
            .map((line) => (
              <div key={line}>{line}</div>
            ))}
        </div>
      )}
    </div>
  );
}
