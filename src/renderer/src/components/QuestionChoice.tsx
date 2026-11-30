import { useId } from 'react';
import { Globe } from 'lucide-react';

/**
 * One answer a question offers, pressed to give it. A choice that says what it entails (#2537) shows its label over a
 * muted line: the button is named by the label alone, which is the answer it sends, and the line describes it.
 * `scopeId` names the note a widening answer is described by.
 */
export function QuestionChoice({ label, description, widens, scopeId, disabled, onChoose }: { label: string; description?: string | null; widens?: boolean; scopeId?: string; disabled?: boolean; onChoose: () => void }) {
  const id = useId();
  const describedBy = [widens ? scopeId : undefined, description ? `${id}-description` : undefined].filter(Boolean).join(' ') || undefined;
  return (
    <button type="button" className={`choice${widens ? ' widens' : ''}${description ? ' described' : ''}`} aria-labelledby={description ? `${id}-label` : undefined} aria-describedby={describedBy} disabled={disabled} onClick={onChoose}>
      {widens && <Globe aria-hidden="true" />}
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
        <span>{label}</span>
      )}
    </button>
  );
}
