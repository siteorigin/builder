import { useId } from 'react';
import { ChevronRight, Globe } from 'lucide-react';

/**
 * One answer a question offers, pressed to give it: a quiet filled row with the panel's trailing chevron, as a change
 * or a place an answer points to is, so it reads as something to press rather than quoted text. A choice that says what
 * it entails (#2537) shows its label over a muted line: the button is named by the label alone, which is the answer it
 * sends, and the line describes it. On a widening question `keeps` marks the answer that keeps the request where it
 * was, set in the stronger weight, so the safe answer leads and the one that widens (with the site-wide globe) never
 * outweighs it; `scopeId` names the note every other answer is described by (a page alone is allowed by it too).
 */
export function QuestionChoice({
  label,
  description,
  widens,
  keeps,
  scopeId,
  disabled,
  onChoose
}: {
  label: string;
  description?: string | null;
  widens?: boolean;
  keeps?: boolean;
  scopeId?: string;
  disabled?: boolean;
  onChoose: () => void;
}) {
  const id = useId();
  const describedBy = [scopeId, description ? `${id}-description` : undefined].filter(Boolean).join(' ') || undefined;
  return (
    <button
      type="button"
      className={`choice${widens ? ' widens' : ''}${keeps ? ' keeps' : ''}${description ? ' described' : ''}`}
      aria-labelledby={description ? `${id}-label` : undefined}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onChoose}
    >
      {widens && <Globe className="choice-reach" aria-hidden="true" />}
      {description ? (
        <span className="choice-text">
          <span className="choice-label" id={`${id}-label`}>
            {label}
          </span>
          <span className="choice-description" id={`${id}-description`}>
            {description}
          </span>
        </span>
      ) : (
        <span className="choice-text">{label}</span>
      )}
      <ChevronRight className="choice-go" aria-hidden="true" />
    </button>
  );
}
