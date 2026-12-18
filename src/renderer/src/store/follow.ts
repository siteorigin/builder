/** What follows a change to the store, heard in the order it is written here. */
import { isContainerScope, refKey, type ElementRef } from '@shared/types';
import { VIEWPORT_PRESETS, scopeForWidth } from '@shared/styles';
import { activeWorkspace } from '../lib/workspace';
import { draftCount, HELD_DRAFT, heldRefusal, onDraftsChange, refusedDraftCount, refusedDraftNote, setDraft } from '../lib/pending';
import { focusWritingShown } from '../lib/focus-writing';
import { useStore, setState } from './instance';
import { setViewport, scopeAtWidth } from './workspace';
import { toastId } from './toasts';
// Its own subscription, to a page an Undo or Redo offered, hears each change before these do.
import './history';

// Focus writing mode ends once the writer no longer shows its article: a post's preview, a page, the SEO view, Site
// settings, another article, the article deleted, the project closed (#3028). Entering the writer again starts without it.
useStore.subscribe((s) => {
  if (s.focusWriting && !focusWritingShown(s)) setState({ focusWriting: null });
});

// Leaving any workspace puts away a refusal said about a choice made there (#3107). A rename's offer stays, out of
// sight until the author is back in the page editor (RenameOffer.tsx, #4085).
useStore.subscribe((s, prev) => {
  if (activeWorkspace(s) === activeWorkspace(prev) || !s.toasts.some((t) => t.here)) return;
  setState({ toasts: s.toasts.filter((t) => !t.here) });
});

// A conversation is read once it shows (#4546), and what was unread in one project is nothing to the next; nor is how its
// requests ended (#5402), though an end heard before any project shows (a window reloaded on one) is that project's.
useStore.subscribe((s, prev) => {
  const key = s.snapshot?.workspaceKey;
  const was = prev.snapshot?.workspaceKey;
  if (key !== was) {
    const cleared = {
      ...(Object.keys(s.chatUnread).length ? { chatUnread: {} } : {}),
      ...(was != null && Object.keys(s.aiRunEnds ?? {}).length ? { aiRunEnds: {} } : {})
    };
    if (Object.keys(cleared).length) return void setState(cleared);
  }
  const id = s.conversation?.id;
  if (id && id !== prev.conversation?.id && s.chatUnread[id]) {
    const { [id]: _read, ...rest } = s.chatUnread;
    setState({ chatUnread: rest });
  }
});

// Held edits are unsaved work: saving or leaving the project says so, as it does for any open draft. One whose save did
// not finish is not lost by leaving: reopening the project finishes it (#1435).
useStore.subscribe((s, prev) => {
  if (s.heldEdits !== prev.heldEdits)
    markDraft(
      HELD_DRAFT,
      s.heldEdits.some((h) => h.save !== 'unfinished')
    );
});

// A hover, focus or pressed state is chosen for one element: selecting another, or another page or component, edits
// (and shows) the resting style again, so the canvas never keeps an element it no longer edits in that state.
useStore.subscribe((s, prev) => {
  if (!s.styleState) return;
  const key = (r: ElementRef | null) => (r ? refKey(r) : null);
  if (
    key(s.selection) !== key(prev.selection) ||
    s.pageId !== prev.pageId ||
    s.definitionMode?.definitionId !== prev.definitionMode?.definitionId ||
    s.templateMode?.collectionId !== prev.templateMode?.collectionId
  )
    useStore.setState({ styleState: null, styleStatePart: null });
});

// One screen size being styled is the size the canvas shows (#4139). Choosing one (in the Inspector, or a jump to a
// style set for it) shows the canvas at its preset, unless the width shown already falls in it; the canvas changing
// size any other way (the width field, a drag of its edge or its arrow keys, the AI's preview control, a live
// session's viewer) takes the styling along, and back out to All sizes at a desktop width, as previewSize does. All
// sizes and the container widths stay as they are at any width.
useStore.subscribe((s, prev) => {
  const scope = s.styleScope;
  if (scope === 'base' || isContainerScope(scope)) return;
  if (scope !== prev.styleScope) {
    if (scopeForWidth(s.viewport) !== scope) setViewport(VIEWPORT_PRESETS[scope]);
    return;
  }
  if (s.viewport === prev.viewport) return;
  const next = scopeAtWidth(scope, s.viewport);
  if (next !== scope) useStore.setState({ styleScope: next });
});

// A property to focus is asked for one element (#4605): selecting another lets an unclaimed request go, so it never
// lands on whatever is selected next. A jump that selects its element asks after selecting it.
useStore.subscribe((s, prev) => {
  const key = (r: ElementRef | null) => (r ? refKey(r) : null);
  if (s.styleFocus && s.styleFocus === prev.styleFocus && key(s.selection) !== key(prev.selection)) useStore.setState({ styleFocus: null });
});

// Desktop alone and a container width look on the canvas just as All sizes does, so another element selected (or one
// just added, or none), another page or another component starts back at All sizes rather than carry either over
// unseen, in the Inspector or on the toolbar's Desktop. Phone and Tablet stay: they are the size the canvas shows.
useStore.subscribe((s, prev) => {
  if (s.styleScope !== 'desktop' && !isContainerScope(s.styleScope)) return;
  const key = (r: ElementRef | null) => (r ? refKey(r) : null);
  if (
    key(s.selection) !== key(prev.selection) ||
    s.pageId !== prev.pageId ||
    s.definitionMode?.definitionId !== prev.definitionMode?.definitionId ||
    s.templateMode?.collectionId !== prev.templateMode?.collectionId
  )
    useStore.setState({ styleScope: 'base' });
});

// The look Edit everywhere styles belongs to that one visit: leaving the component, or editing another, starts again
// on its base design. A look that is gone (an Undo, a removal) is forgotten whatever is on screen, so one made again
// later under the same ID is not styled without being chosen.
useStore.subscribe((s, prev) => {
  // The option the preview took Style away from is the same visit's too, and is forgotten with its option, so a new one
  // made under the same ID is never offered back.
  const left = s.variantStyleLeft;
  if (
    left &&
    (s.definitionMode?.definitionId !== left.definitionId ||
      (s.snapshot !== prev.snapshot &&
        !Object.hasOwn(s.snapshot?.state.components[left.definitionId]?.variantAxes?.[left.axis]?.options ?? {}, left.variant)))
  )
    useStore.setState({ variantStyleLeft: null });
  const v = s.variantStyle;
  if (!v) return;
  if (s.definitionMode?.definitionId !== prev.definitionMode?.definitionId) return void useStore.setState({ variantStyle: null });
  if (s.snapshot === prev.snapshot) return;
  const options = s.snapshot?.state.components[v.definitionId]?.variantAxes?.[v.axis]?.options;
  if (!options || !Object.hasOwn(options, v.variant)) useStore.setState({ variantStyle: null });
});

// Text a field's check refused, kept as it is left, said as it changes: retained apart from the draft it holds open, so
// marking that draft alone may say nothing new.
onDraftsChange(() => {
  const r = heldRefusal();
  useStore.setState({ checkRefusal: r?.message, checkRefusalShown: !!r?.field });
});

/** Mark or clear an uncommitted edit (a field, an inline rename, canvas text) so the toolbar says "Editing…". */
export function markDraft(key: string, on: boolean, note?: string | null) {
  if (!setDraft(key, on, note)) return;
  useStore.setState({ drafting: draftCount(), refusedDrafts: refusedDraftCount(), refusedNote: refusedDraftNote() });
  // A new draft retires any "saved" notice still on screen: it no longer describes what you are typing.
  if (on) {
    const toasts = useStore.getState().toasts;
    useStore.setState({
      savedRetired: toastId,
      ...(toasts.some((t) => t.kind === 'success') ? { toasts: toasts.filter((t) => t.kind !== 'success') } : {})
    });
  }
}
