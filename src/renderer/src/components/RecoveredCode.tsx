import { useEffect, useRef, useSyncExternalStore } from 'react';
import { History } from 'lucide-react';
import type { DraftCopy } from '@shared/draft-copies';
import { useStore } from '../store';
import { CopiedStatus, useCopyText } from './ui';
import { dropDraftCopy, keepDraftCopy, onDraftCopiesChange, recoveredDraftCopy, reviewDraftCopy, settleDraftCopy, takeDraftCopy } from '../lib/draft-copies';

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
}

/**
 * A code editor's unsaved text, kept for a crash (#3838, lib/draft-copies.ts), and taken back when the editor shows the
 * same code again: put back as its unsaved edit while the code still holds exactly what editing began from, at the same
 * project revision; already saved, it is let go; otherwise it is offered (`offer`) for the author to use, copy or
 * discard, never put back on its own. Nothing is ever saved from here: the editor's own Save does that.
 */
export function useCodeCopy({ key, label, saved, edit, restore, revert }: CodeCopyOptions): { offer: DraftCopy | null; use: () => void; discard: () => void } {
  const snap = useStore((s) => s.snapshot);
  const opening = snap?.workspaceKey;
  // What editing began from: the code as it was then, and the project's revision.
  const start = useRef<{ base: string; revision: number } | null>(null);
  const holds = useRef<string | null>(null);
  const latest = useRef({ saved, edit, restore, revert });
  latest.current = { saved, edit, restore, revert };
  const dirty = key !== null && saved !== null && edit !== null && edit !== saved;
  if (!dirty) start.current = null;
  else start.current ??= { base: saved, revision: snap?.revision ?? 0 };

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
      if (key && holds.current === key) dropDraftCopy(key);
      holds.current = null;
    },
    [key]
  );

  /** Take the copy in as the editor's unsaved edit, against what the code holds now. */
  const takeIn = (k: string) => {
    const now = latest.current;
    const copy = takeDraftCopy(k, () => latest.current.revert());
    if (!copy || now.saved === null) return;
    start.current = { base: now.saved, revision: useStore.getState().snapshot?.revision ?? 0 };
    holds.current = k;
    now.restore(copy.text);
  };

  useEffect(() => {
    if (!key) return;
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
  }, [key, saved !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const found = useSyncExternalStore(onDraftCopiesChange, () => (key ? recoveredDraftCopy(key) : undefined));
  return {
    offer: found?.state === 'changed' ? found.copy : null,
    use: () => key && takeIn(key),
    discard: () => key && settleDraftCopy(key)
  };
}

/** The offer of code kept from before the editor stopped that was not put back, because the code changed since. */
export function RecoveredCodeOffer({ offer, onUse, onDiscard, busy }: { offer: DraftCopy; onUse: () => void; onDiscard: () => void; busy?: boolean }) {
  const [copied, copy] = useCopyText();
  return (
    <div className="scope-note source-stale code-recovered" role="group" aria-label="Changes kept from before the editor stopped">
      <History aria-hidden="true" />
      <span className="grow">
        <strong>Changes you made here before the editor stopped were kept.</strong> This code has changed since, so they were not put back. Using them replaces what the editor shows with them, unsaved.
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
