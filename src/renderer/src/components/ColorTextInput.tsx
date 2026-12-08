import { useId, useState } from 'react';
import { normalizeColorText } from '@shared/color-names';
import { STRICT_COLOR_PROPS, scrimVars } from '@shared/styles';
import { scrimColorVars } from '@engine/effective-tokens';
import { useStore } from '../store';
import { DraftInput } from './ui';
import { colorFieldProblem } from '@shared/color';

/**
 * A colour typed as text. It is checked before it is sent: text it refuses stays in the field, with the reason beside
 * it, until it is corrected or discarded (Escape), so nothing is left over the canvas. A hex typed without its # is
 * saved with one. The reason belongs to the field: one opened again starts with none. Refused text stays while the
 * saved colour changes under it (a pick with the swatch, an undo, the AI), so the reason says what is saved instead.
 */
export function ColorTextInput({
  propId = 'color',
  value,
  onSave,
  className,
  errorClassName,
  placeholder,
  autoFocus,
  ariaLabel,
  describedBy,
  id,
  problemOf,
  onClear,
  onLive
}: {
  /** The style property the colour is for ('background' also takes a gradient); a site colour is 'color'. */
  propId?: string;
  value: string;
  onSave: (color: string) => unknown;
  className: string;
  errorClassName?: string;
  placeholder?: string;
  autoFocus?: boolean;
  ariaLabel?: string;
  describedBy?: string;
  id?: string;
  /** Why typed text can't be saved, for a field that takes something other than a style colour (a scrim). */
  problemOf?: (text: string) => { message: string } | null;
  /** For a field that can be emptied: what emptying it saves. Without it, empty text puts the saved colour back. */
  onClear?: () => unknown;
  /** Each colour typed that could be saved, as it is typed, and null when the text is not one or is put back (Escape). */
  onLive?: (color: string | null) => void;
}) {
  // An outline's or decoration's colour (and a shadow layer's, checked the same way) may only follow a site colour there is.
  const project = useStore((s) => (STRICT_COLOR_PROPS.has(propId ?? '') ? s.snapshot?.state : undefined));
  const unknown = (t: string) =>
    project && scrimVars(t).some((v) => !scrimColorVars(project).has(v)) ? { message: 'That is not one of the site’s colors.' } : null;
  const refuse = (t: string) => (!t.trim() ? null : problemOf ? problemOf(t) : (colorFieldProblem(t, propId) ?? unknown(t)));
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  return (
    <>
      <DraftInput
        id={id}
        className={className}
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        check={refuse}
        onProblem={(p) => setProblem(p?.message ?? null)}
        // Text the check refuses never reaches the project, even from a field that goes away while focused, so a saved
        // colour is never cleared by it.
        onCommit={(t) => (!t.trim() ? (onClear ? onClear() : false) : refuse(t) ? false : onSave(normalizeColorText(t)))}
        onLive={onLive && ((t) => onLive(!t.trim() || refuse(t) ? null : normalizeColorText(t)))}
        onRevert={onLive && (() => onLive(null))}
        ariaLabel={ariaLabel}
        aria-invalid={problem ? true : undefined}
        aria-describedby={[problem ? problemId : undefined, describedBy].filter(Boolean).join(' ') || undefined}
      />
      {problem && (
        <div className={`field-error${errorClassName ? ` ${errorClassName}` : ''}`} id={problemId} role="alert">
          {problem}{' '}
          <span className="field-saved">
            Not saved.
            {value && (
              <>
                {' '}
                The saved {propId === 'background' ? 'value' : 'color'} is still <bdi>{value}</bdi>.
              </>
            )}
          </span>
        </div>
      )}
    </>
  );
}
