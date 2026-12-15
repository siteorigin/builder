import { useRef } from 'react';
import type { ViewAsRole } from '@shared/view-as';
import { useStore } from '../store';
import { viewAsLabel, viewAsRole } from '../lib/view-as';

/** What each role's preview shows, said as it starts (ViewAsStatus). */
const VIEW_AS_DETAIL: Readonly<Record<ViewAsRole, string>> = {
  content: 'The editor a client gets with the design locked: only the words, pictures, SEO and posts change.',
  'copy-editor': 'The editor a live session’s copy editor gets: only the words and pictures on the site’s pages change.'
};

/**
 * What the preview is now, said as it starts, changes role or ends (#5206): always on the page, so the first change is
 * heard too, as a region added with its words may not be.
 */
export function ViewAsStatus() {
  const role = useStore(viewAsRole);
  const was = useRef(false);
  const text = role
    ? `Viewing the editor as ${viewAsLabel(role)}. ${VIEW_AS_DETAIL[role]} Only your view changes. Edits you make are saved to this project.`
    : was.current
      ? 'Back to Author view.'
      : '';
  if (role) was.current = true;
  return (
    <span className="sr-only" role="status">
      {text}
    </span>
  );
}
