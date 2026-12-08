import { useId, useState } from 'react';
import type { StyleValue } from '@shared/types';
import { ORIGIN_CENTER, originName, parseOrigin, type OriginPoint } from '@shared/transforms';
import { DraftInput } from '../components/ui';
import { originToSave, readPercent } from '../lib/transform-fields';

/** The nine points the pad offers, a row at a time from the top left. */
const PAD: OriginPoint[] = [0, 50, 100].flatMap((y) => [0, 50, 100].map((x) => ({ x, y })));
const CENTER = parseOrigin(ORIGIN_CENTER)!;

/**
 * An origin (#4600): a 3×3 pad of the box's corners, edges and middle, and its Left and Top as percentages of the box,
 * for any point between. Choosing the middle clears the property where nothing under it sets another point.
 */
export function OriginControl({
  label,
  value,
  under,
  describedBy,
  onSet
}: {
  label: string;
  value: StyleValue | undefined;
  /** What shows through where nothing is set here. */
  under: StyleValue | undefined;
  describedBy?: string;
  onSet: (v: StyleValue | null) => unknown;
}) {
  const point = parseOrigin(value) ?? parseOrigin(under) ?? CENTER;
  const inherited = value === undefined;
  const choose = (p: OriginPoint) => {
    const next = originToSave(p, under);
    if (next === (value === undefined ? null : String(value).trim())) return;
    onSet(next);
  };
  return (
    <div className="style-origin" role="group" aria-label={label} aria-describedby={describedBy}>
      <div className="style-origin-pad">
        {PAD.map((p) => {
          const name = originName(p)!;
          const on = p.x === point.x && p.y === point.y;
          return (
            <button
              key={name}
              type="button"
              className={`style-origin-dot${on ? ' is-on' : ''}${on && inherited ? ' is-inherited' : ''}`}
              aria-label={`${label}: ${name}`}
              aria-pressed={on}
              data-origin={`${p.x} ${p.y}`}
              onClick={() => choose(p)}
            >
              <span aria-hidden="true" />
            </button>
          );
        })}
      </div>
      <div className="style-origin-fields">
        <Percent label={label} name="Left" value={point.x} inherited={inherited} onCommit={(x) => choose({ x, y: point.y })} />
        <Percent label={label} name="Top" value={point.y} inherited={inherited} onCommit={(y) => choose({ x: point.x, y })} />
      </div>
    </div>
  );
}

function Percent({
  label,
  name,
  value,
  inherited,
  onCommit
}: {
  label: string;
  name: string;
  value: number;
  inherited: boolean;
  onCommit: (n: number) => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  return (
    <>
      <label className="style-piece">
        <span className="style-piece-name">{name}</span>
        <DraftInput
          className={`input sm style-input${inherited ? ' is-inherited' : ' is-set'}`}
          value={String(value)}
          ariaLabel={`${label} ${name.toLowerCase()}, percent`}
          check={(t) => (readPercent(t) !== null ? null : { message: 'Use a percentage from 0 to 100.' })}
          onProblem={(p) => setProblem(p?.message ?? null)}
          onCommit={(t) => {
            const n = readPercent(t);
            if (n === null) return false;
            onCommit(n);
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? problemId : undefined}
        />
        <span className="style-filter-unit" aria-hidden="true">
          %
        </span>
      </label>
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem} <span className="field-saved">Not saved.</span>
        </div>
      )}
    </>
  );
}
