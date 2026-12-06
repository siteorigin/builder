import { useEffect, useRef, useSyncExternalStore } from 'react';
import { History } from 'lucide-react';
import type { DraftCopy } from '@shared/draft-copies';
import { useStore } from '../store';
import { CopiedStatus, useCopyText } from './ui';
import {
  dropDraftCopy,
  keepDraftCopy,
  liveDraftCopy,
  onDraftCopiesChange,
  recoveredDraftCopy,
  releaseDraftCopy,
  reviewDraftCopy,
  settleDraftCopy,
  takeDraftCopy
} from '../lib/draft-copies';

export interface CodeCopyOptions {
  /** Where the code belongs, lasting across a reload and a reopen (`code:file:<path>`); null until the code is read. */
  key: string | null;
  /** What it was for, for its notice: "Edit src/lib/format.ts". */
  label: string;
  /** What the file or component holds now, as last read; null until it is read. */
  saved: string | null;
  /** The editor's unsaved text, or null while it holds none. */
  edit: string | null;
  /** Put `text` in the editor as its unsaved edit. */
  restore: (text: string) => void;
  /** Put the editor back to what is saved, nothing kept: its notice's Discard. */
  revert: () => void;
  /** Whether unsaved text the editor closes on stays kept, as a dialog keeps its form for the next opening: its copy
   *  then stays too, until the next showing takes it up. */
  keepOnClose?: () => boolean;
  /** Whether the editor shows now (default true). A hidden one (another mode of its dialog is open) still keeps what it
   *  holds, but takes nothing back and offers nothing until it shows. */
  shown?: boolean;
}

/** Where a copy kept for this editor began, when it began from the code as it is now. */
const sameStart = (c: DraftCopy | undefined, saved: string): { base: string; revision: number } | undefined =>
  c && c.base === saved ? { base: c.base, revision: c.revision } : undefined;

/**
 * A code editor's unsaved text, kept for a crash (#3838, lib/draft-copies.ts), and taken back when the editor shows the
 * same code again: put back as its unsaved edit while the code still holds exactly what editing began from, at the same
 * project revision; already saved, it is let go; otherwise it is offered (`offer`) for the author to use, copy or
 * discard, never put back on its own. Nothing is ever saved from here: the editor's own Save does that.
 */
export function useCodeCopy({ key, label, saved, edit, restore, revert, keepOnClose, shown = true }: CodeCopyOptions): {
  offer: DraftCopy | null;
  use: () => void;
  discard: () => void;
} {
  const snap = useStore((s) => s.snapshot);
  const opening = snap?.workspaceKey;
  // What editing began from: the code as it was then, and the project's revision.
  const start = useRef<{ base: string; revision: number } | null>(null);
  const holds = useRef<string | null>(null);
  const latest = useRef({ saved, edit, restore, revert, keepOnClose });
  latest.current = { saved, edit, restore, revert, keepOnClose };
  const dirty = key !== null && saved !== null && edit !== null && edit !== saved;
  if (!dirty) start.current = null;
  // Shown again on what it kept (a dialog reopened on its kept form): editing began where that copy began.
  else start.current ??= (key && sameStart(liveDraftCopy(key), saved)) || { base: saved, revision: snap?.revision ?? 0 };

  useEffect(() => {
    if (!key) return;
    if (dirty && start.current) {
      holds.current = key;
      keepDraftCopy(opening, key, { label, text: edit, base: start.current.base, revision: start.current.revision });
    } else if (holds.current === key) {
      holds.current = null;
      dropDraftCopy(key);
    }
  });
  // Another file shown, or the editor closed (its changes saved or discarded first): what it kept goes. An editor that
  // failed writes nothing more, so this takes nothing from its reload.
  useEffect(
    () => () => {
      if (key && holds.current === key) {
        // Kept for the next opening: the copy stays, and its notice no longer calls on this editor.
        if (latest.current.keepOnClose?.()) releaseDraftCopy(key);
        else dropDraftCopy(key);
      }
      holds.current = null;
    },
    [key]
  );

  /** Take the copy in as the editor's unsaved edit, against what the code holds now. One set aside beside newer changes
   *  (`key~`) replaces them, and is kept under the editor's own key from then on. */
  const takeIn = (k: string) => {
    const now = latest.current;
    if (!key || now.saved === null) return;
    const copy = takeDraftCopy(k, () => latest.current.revert());
    if (!copy) return;
    if (k !== key) dropDraftCopy(k);
    start.current = { base: now.saved, revision: useStore.getState().snapshot?.revision ?? 0 };
    holds.current = key;
    now.restore(copy.text);
  };

  useEffect(() => {
    if (!key || !shown) return;
    const takeUp = () => {
      const now = latest.current;
      const found = recoveredDraftCopy(key);
      const at = useStore.getState().snapshot;
      if (found?.state !== 'waiting' || now.saved === null || !at || (now.edit !== null && now.edit !== now.saved)) return;
      const c = found.copy;
      if (c.text === now.saved) return settleDraftCopy(key);
      if (c.base !== now.saved || c.revision !== at.revision) return reviewDraftCopy(key);
      takeIn(key);
    };
    takeUp();
    return onDraftCopiesChange(takeUp);
  }, [key, saved !== null, shown]); // eslint-disable-line react-hooks/exhaustive-deps

  // The oldest copy kept to look at: its own key, or one set aside beside newer changes (`key~`, `key~~`, …).
  const offered = () => {
    if (!key || !shown) return undefined;
    for (let k = key, i = 0; i < 8; k += '~', i++) {
      const r = recoveredDraftCopy(k);
      if (r?.state === 'changed') return r;
    }
    return undefined;
  };
  const found = useSyncExternalStore(onDraftCopiesChange, offered, offered);
  const offer = found?.state === 'changed' ? found.copy : null;
  return {
    offer,
    use: () => offer && takeIn(offer.key),
    discard: () => offer && settleDraftCopy(offer.key)
  };
}

/** The offer of code kept from before the editor stopped that was not put back, because the code changed since. */
export function RecoveredCodeOffer({
  offer,
  onUse,
  onDiscard,
  busy
}: {
  offer: DraftCopy;
  onUse: () => void;
  onDiscard: () => void;
  busy?: boolean;
}) {
  const [copied, copy] = useCopyText();
  return (
    <div className="scope-note site code-recovered" role="group" aria-label="Changes kept from before the editor stopped">
      <History aria-hidden="true" />
      <span className="grow">
        <strong>Changes you made here before the editor stopped were kept.</strong> This code, or the project, has changed since, so they
        were not put back. Using them replaces what the editor shows with them, unsaved.
      </span>
      <button className="btn btn-sm" disabled={busy} onClick={onUse}>
        Use my changes
      </button>
      <button className="btn btn-sm" onClick={() => copy(offer.text)}>
        {copied ? (copied === 'yes' ? 'Copied' : 'Could not copy') : 'Copy'}
      </button>
      <button className="btn btn-sm btn-ghost" onClick={onDiscard}>
        Discard
      </button>
      <CopiedStatus copied={copied} />
    </div>
  );
}
