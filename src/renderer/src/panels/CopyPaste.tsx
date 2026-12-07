import { ClipboardCopy, ClipboardPaste, Scissors } from 'lucide-react';
import type { MenuItem } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { api, getState, useStore, type State } from '../store';
import { copiedHere, pasteFromMenu } from '../lib/clipboard';
import { shortcutLabel } from '../lib/shortcut-keys';

/** A shortcut as this computer writes it: ⌘C on a Mac, Ctrl+C elsewhere (see shortcutLabel). */
export const platformKeys = (k: string) => shortcutLabel(k, api.platform);

/** What a menu does for Cut, Copy and Paste: `cut` when the selection can be both copied and deleted (#4170), `copy`
 *  when it can be copied (content on a page), `paste` where a paste is offered. Each is left out of the menu when null
 *  (or, for `cut`, not given). */
export interface CopyPasteActions {
  cut?: (() => void) | null;
  copy: (() => void) | null;
  paste: (() => void) | null;
}

function itemsFor(actions: CopyPasteActions, here: State['copyNote'], readOnly: boolean, editing: boolean): MenuItem[] {
  // Content pastes in the opening of the project it was copied in, a component in that project (see copiedHere): a
  // menu opened anywhere else has nothing to paste. A component says which, as its paste adds another of it (#3467).
  const label = here?.kind === 'component' ? `Paste ${here.label}` : 'Paste';
  return [
    ...(actions.cut ? [{ label: 'Cut', icon: <Scissors />, shortcut: platformKeys('⌘X'), onSelect: actions.cut }] : []),
    ...(actions.copy ? [{ label: 'Copy', icon: <ClipboardCopy />, shortcut: platformKeys('⌘C'), onSelect: actions.copy }] : []),
    // Stays in the menu, unavailable, until something is copied (and while the page is only being previewed): the way to
    // paste is then there to be found.
    ...(actions.paste
      ? [
          {
            label,
            icon: <ClipboardPaste />,
            shortcut: platformKeys('⌘V'),
            disabled: !here || readOnly || !editing,
            onSelect: actions.paste
          }
        ]
      : [])
  ];
}

/** Copy and Paste for a menu opened now (Canvas, Layers). */
export function copyPasteItems(actions: CopyPasteActions): MenuItem[] {
  const s = getState();
  return itemsFor(actions, copiedHere(s), !!s.snapshot?.readOnly, s.mode === 'edit');
}

/** The same items for the Inspector's actions menu, kept current as a copy is taken. */
export function useCopyPasteItems(actions: CopyPasteActions): MenuItem[] {
  const here = useStore((s) => copiedHere(s));
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const editing = useStore((s) => s.mode === 'edit');
  return itemsFor(actions, here, readOnly, editing);
}

/**
 * A button that pastes what was copied onto the page being edited, for a page with no section to open a menu on.
 * Nothing is drawn until something is copied here.
 */
export function PasteHere({ className, follow = false }: { className?: string; follow?: boolean }) {
  const copied = useStore((s) => copiedHere(s));
  const available = useStore((s) => s.mode === 'edit' && !s.snapshot?.readOnly);
  if (!copied || !available) return null;
  return (
    <Tooltip shortcut="paste">
      <button className={className} onClick={() => pasteFromMenu(follow)}>
        <ClipboardPaste /> Paste {copied.label}
      </button>
    </Tooltip>
  );
}
