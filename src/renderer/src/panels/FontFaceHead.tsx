import { Fragment } from 'react';
import { Trash2 } from 'lucide-react';

/**
 * A font file's row header in Assets → Fonts: what tells the file apart ("Regular italic · Cyrillic Extended · 43 KB")
 * and its Remove button. Each part keeps its own separator and never breaks inside, so a narrow row breaks only between
 * parts; the space that allows the break sits between the parts, outside them, or the title has nowhere to wrap and
 * runs under the button (#1788).
 */
export function FontFaceHead({ parts, removeTitle, removeLabel, onRemove }: { parts: string[]; removeTitle: string; removeLabel: string; onRemove?: () => void }) {
  return (
    <div className="font-face-head">
      <span className="font-face-title">
        {parts.map((p, i) => (
          <Fragment key={i}>
            {i > 0 && ' '}
            <span className={i === parts.length - 1 ? 'font-face-size' : undefined}>
              {i > 0 && '· '}
              {p}
            </span>
          </Fragment>
        ))}
      </span>
      <button className="icon-btn sm font-remove" title={removeTitle} aria-label={removeLabel} onClick={onRemove}>
        <Trash2 />
      </button>
    </div>
  );
}
