import './ViewAs.css';
import { useRef } from 'react';
import { Eye, Undo2 } from 'lucide-react';
import type { ViewAsRole } from '@shared/view-as';
import { useStore } from '../store';
import { Tooltip } from '../components/Tooltip';
import { backToAuthor, viewAsLabel, viewAsRole } from '../lib/view-as';

/** What each role's preview shows, said under the pill's name. */
const VIEW_AS_DETAIL: Readonly<Record<ViewAsRole, string>> = {
  content: 'The editor a client gets with Content mode on: the site’s design is protected.',
  'copy-editor': 'The editor a live session’s copy editor gets: only the words and pictures on the site’s pages change.'
};

/**
 * The preview's place in the toolbar (#5206), where a live session's guest has its session: which role the author is
 * viewing the editor as, and the way back to their own editor in one click (or ⇧⌘B). Nothing while there is no preview.
 */
export function ViewAsPill({ compact = false }: { compact?: boolean }) {
  const role = useStore(viewAsRole);
  if (!role) return null;
  const label = viewAsLabel(role);
  return (
    <div className="view-as" data-role={role}>
      <span className="btn btn-sm view-as-pill" title={VIEW_AS_DETAIL[role]}>
        <Eye aria-hidden="true" className="view-as-glyph" />
        <span className="ellipsis">{compact ? label : `Viewing as ${label}`}</span>
      </span>
      <Tooltip label={compact ? 'Back to Author' : undefined} shortcut="backToAuthor" state="Your own editor, with everything">
        <button
          type="button"
          className={`btn btn-sm view-as-back${compact ? ' icon-only' : ''}`}
          aria-label={compact ? 'Back to Author' : undefined}
          onClick={() => void backToAuthor()}
        >
          <Undo2 aria-hidden="true" />
          {!compact && 'Back to Author'}
        </button>
      </Tooltip>
    </div>
  );
}

/**
 * What the preview is now, said as it starts, changes role or ends (#5206): always on the page, so the first change is
 * heard too, as a region added with its words may not be.
 */
export function ViewAsStatus() {
  const role = useStore(viewAsRole);
  const was = useRef(false);
  const text = role ? `Viewing the editor as ${viewAsLabel(role)}. ${VIEW_AS_DETAIL[role]}` : was.current ? 'Back to Author view.' : '';
  if (role) was.current = true;
  return (
    <span className="sr-only" role="status">
      {text}
    </span>
  );
}
