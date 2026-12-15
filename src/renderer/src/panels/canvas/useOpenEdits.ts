import { useEffect, useRef, useState } from 'react';
import { CANVAS_DRAFT } from '../../lib/pending';
import { markDraft } from '../../store';
import type { selectedTextsOf } from '../../lib/payload';
import type { PendingTextEdit, TypeHint } from './inline-edit-state';
import { setLiveCanvasDrafts } from '../../lib/canvas-drafts';

/** The text edits open on the page. */
export function useOpenEdits() {
  /** An inline text edit is open on the page: the selection and chip say so, with a way to finish. */
  const [editing, setEditing] = useState(false);
  /** The latest text edit open on the page: what its toolbar says of where it shows is read from what it saves to. */
  const [openEdit, setOpenEdit] = useState<PendingTextEdit | null>(null);
  /** The one the page last said it opened: only then is its reach said aloud, never for an edit it refused. */
  const [startedEdit, setStartedEdit] = useState<PendingTextEdit | null>(null);
  /** Text a press has just selected, whose toolbar says how to type in it (#6366): shown while it stays selected. */
  const [typeHint, setTypeHint] = useState<TypeHint | null>(null);
  /** The inline edit the editor started; the preview cannot commit text on its own. */
  /** Inline text edits in progress, with the project and the AI's activity when each began. */
  const pendingEdits = useRef(new Map<string, PendingTextEdit>());
  // Text still open on the page is not offered back: it is there to carry on with.
  useEffect(() => setLiveCanvasDrafts(() => new Set(pendingEdits.current.keys())), []);
  /** The marked text the page last reported for the selection it measured (`desc`, as JSON), which Edit text from the
   *  chip and menu begins on for a code placement or its part (#2263). Kept in a ref too, for an edit begun a moment later. */
  const [selTexts, setSelTexts] = useState<{ desc: string; texts: ReturnType<typeof selectedTextsOf> }>({ desc: 'null', texts: [] });
  const selTextsAt = useRef(selTexts);

  /** Unsaved change shows while an open edit's text differs from what it began as, as the page reports (#3768): not
   *  for an edit only opened, and no longer once the typing is taken back. */
  function markTypedEdits() {
    markDraft(
      CANVAS_DRAFT,
      [...pendingEdits.current.values()].some((e) => e.changed)
    );
  }

  return {
    editing,
    setEditing,
    openEdit,
    setOpenEdit,
    startedEdit,
    setStartedEdit,
    typeHint,
    setTypeHint,
    pendingEdits,
    selTexts,
    setSelTexts,
    selTextsAt,
    markTypedEdits
  };
}

export type OpenEdits = ReturnType<typeof useOpenEdits>;
