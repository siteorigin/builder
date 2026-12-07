import { Fragment, type ReactNode } from 'react';
import { ChevronRight, FileText, Palette, Settings2, SlidersHorizontal } from 'lucide-react';
import { type ChatChange, type FieldLocation } from '@shared/api';
import { getState, setState, toast, inspectorFocusRequest } from '../../store';
import {
  contentChoiceCount,
  openCollectionList,
  openComponentStudio,
  openFromChat,
  openLayout,
  selectPage,
  showArchiveLayout
} from '../../lib/actions';
import { openChangeView, openEditorDestination } from '../../lib/open-destination';
import { changeTarget, locationTarget } from '../../lib/result';

/** Where a located place opens, for its button: Site settings, Site styles, the Inspector, or the entry in Content. */
function opensIn(l: FieldLocation): { label: string; icon: ReactNode } {
  const kind = l.destination.kind;
  // Every site setting is in Site settings (#2894, #2896); a colour is in Site styles.
  if (kind === 'site') return { label: 'Site settings', icon: <Settings2 /> };
  if (kind === 'colors') return { label: 'Site styles', icon: <Palette /> };
  if (kind === 'entry') return { label: 'Content', icon: <FileText /> };
  return { label: 'Inspector', icon: <SlidersHorizontal /> };
}

/** The places an answer points to, each with the way to open it. */
export function Locations({ list }: { list: FieldLocation[] }) {
  return (
    <ul className="locations" aria-label="Where to change it">
      {list.map((l, i) => {
        const at = opensIn(l);
        return (
          <li key={i}>
            {/* One row goes there: the place in the author's words, then where it opens, as the change rows do. */}
            <button className="location-link" onClick={() => openLocation(l)}>
              <span className="location-icon" aria-hidden="true">
                {at.icon}
              </span>
              <span className="location-text">
                {/* A short level keeps its words together, so a line breaks between levels, not inside a field's name. */}
                <span className="location-path">
                  {l.path.map((part, j) => (
                    <Fragment key={j}>
                      {j > 0 && ' → '}
                      <span className={part.length <= 28 ? 'whole' : undefined}>{part}</span>
                    </Fragment>
                  ))}
                </span>
                <span className="location-where">Open in {at.label}</span>
              </span>
              <ChevronRight className="change-go" aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Open a located place where it is now: a component's field on its page, selected in the Inspector with the list item
 * open and the field focused; anything else where the editor edits it. Nothing in the site changes. A place that has
 * gone is said so, and nothing moves.
 */
export function openLocation(l: FieldLocation) {
  const s = getState();
  const st = s.snapshot?.state;
  if (!st || !s.snapshot) return;
  const target = locationTarget(st, s.pageId, l);
  if ('error' in target) return toast(target.error, 'info');
  if ('destination' in target) return openEditorDestination(target.destination);
  const d = l.destination;
  if (d.kind !== 'prop') return;
  selectPage(target.pageId);
  setState({
    selection: target.selection,
    mode: 'edit',
    rightTab: 'inspect',
    dockOpen: true,
    inspectorFocus: inspectorFocusRequest({
      opening: s.snapshot.workspaceKey,
      owner: target.selection.owner,
      nodeId: d.nodeId,
      prop: d.prop,
      ...(d.itemId !== undefined ? { itemId: d.itemId, field: d.field } : d.field !== undefined ? { field: d.field } : {}),
      label: l.path.at(-1) ?? 'That field'
    })
  });
}

/** The latest change opened from a result card: one that waits for the open entry to save gives way to a newer click. */
let changeOpening = 0;

/**
 * Show a change: its page, a collection's layout on the canvas or a component in Component Studio (each at the
 * element when it is still there), an entry in the post writer, a collection's entries in Content, or a section of
 * Site styles, Assets or Site settings' Project group.
 */
export function openChange(c: ChatChange) {
  const snap = getState().snapshot;
  if (!snap) return;
  const target = changeTarget(snap.state, getState().pageId, c);
  if (!target) return;
  if ('error' in target) return toast(target.error, 'info');
  const seq = ++changeOpening;
  if ('view' in target) {
    openChangeView(target.view, snap.workspaceKey);
    if (target.note) toast(target.note, 'info');
    return;
  }
  // A newer click, another project, or a choice made in Content while the open entry saved: that stands instead.
  const { post, contentCollection } = getState();
  const choices = contentChoiceCount();
  const still = () => {
    const now = getState();
    return (
      seq === changeOpening &&
      choices === contentChoiceCount() &&
      now.snapshot?.workspaceKey === snap.workspaceKey &&
      now.post === post &&
      now.contentCollection === contentCollection
    );
  };
  if ('entry' in target) return openFromChat({ kind: 'entry', ...target.entry }, still);
  if ('collectionId' in target) return void openCollectionList(target.collectionId, still);
  if ('owner' in target) {
    // An element is selected where it is, as a Project health finding opens one; else the layout or component itself.
    if (target.selection) openEditorDestination({ kind: 'element', owner: target.owner, nodeId: target.selection.nodeId });
    else if (target.owner.kind === 'template') openLayout(target.owner.id);
    else if (target.owner.kind === 'archive') showArchiveLayout(target.owner.id);
    else openComponentStudio(target.owner.id);
  } else {
    // The element changed, or the page itself when the change was to the page or the element has gone.
    selectPage(target.pageId, target.selection);
  }
  if (target.note) toast(target.note, 'info');
}
