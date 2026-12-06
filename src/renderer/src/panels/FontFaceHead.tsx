import { Fragment } from 'react';
import { Trash2 } from 'lucide-react';
import { Tooltip } from '../components/Tooltip';

/**
 * A font file's row header in Assets → Fonts: what tells the file apart ("Regular italic · Cyrillic Extended"), its face
 * first and the rest quieter, and its Remove button. Each part keeps its own separator and never breaks inside, so a narrow row breaks only between
 * parts; the space that allows the break sits between the parts, outside them, or the title has nowhere to wrap and
 * runs under the button (#1788).
 */
export function FontFaceHead({
  id,
  parts,
  removeNote,
  removeLabel,
  onRemove
}: {
  /** The title's ID, so the file's own fields can name it. */ id?: string;
  parts: string[];
  removeNote?: string;
  removeLabel: string;
  onRemove?: () => void;
}) {
  return (
    <div className="font-face-head">
      <span className="font-face-title" id={id}>
        {parts.map((p, i) => (
          <Fragment key={i}>
            {i > 0 && ' '}
            <span className={i > 0 ? 'font-face-part' : undefined}>
              {i > 0 && '· '}
              {p}
            </span>
          </Fragment>
        ))}
      </span>
      <Tooltip label="Remove" state={removeNote}>
        <button className="icon-btn sm font-remove" aria-label={removeLabel} onClick={onRemove}>
          <Trash2 />
        </button>
      </Tooltip>
    </div>
  );
}
