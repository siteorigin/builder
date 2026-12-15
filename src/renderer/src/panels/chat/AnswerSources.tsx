import { useCallback } from 'react';
import type { ChatMessage } from '@shared/api';
import { HelpSources } from '../../components/HelpSources';
import type { HelpHere } from '../../lib/help-destinations';
import { aiShown } from '../../lib/right-rail';
import { focusWritingShown } from '../../lib/focus-writing';
import { getState, navigationMark, useStore } from '../../store';

const PROJECT: HelpHere = { surface: 'project' };

/** How a turn ended for its answer to cite Help: with the model's words, never stopped or failed (#5810). */
const ANSWERED: ReadonlySet<string> = new Set(['completed', 'partial', 'no-changes']);

/**
 * The Studio Help a finished turn's answer was given from (#5815), under it in the editor's chat. Only a turn that ended
 * with its answer cites any, as stored, and not one a live session's guest asked for or one History holds as undone.
 * A row or its action does anything only while the chat is shown (not under Focus writing), in the conversation it was pressed in, with no move
 * to another conversation asked for since. Each conversation has its own: a fork keeps the answer's ID, never its rows'
 * state.
 */
export function AnswerSources({ m, reverted = false }: { m: ChatMessage; reverted?: boolean }) {
  const conversationId = useStore((s) => s.conversation?.id ?? null);
  const guard = useCallback(() => {
    const mark = navigationMark();
    return () => {
      const s = getState();
      // Shown as the View menu reads it: Focus writing hides the column without closing it.
      return !!conversationId && s.conversation?.id === conversationId && aiShown(s) && !focusWritingShown(s) && navigationMark() === mark;
    };
  }, [conversationId]);
  const r = m.result;
  if (!r || m.guest || reverted || !ANSWERED.has(r.status) || !conversationId) return null;
  return <HelpSources key={conversationId} sources={r.helpSources} here={PROJECT} guard={guard} />;
}
