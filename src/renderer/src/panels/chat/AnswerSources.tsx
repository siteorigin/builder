import { useCallback } from 'react';
import type { ChatMessage } from '@shared/api';
import { HelpSources } from '../../components/HelpSources';
import type { HelpHere } from '../../lib/help-destinations';
import { getState, useStore } from '../../store';

const PROJECT: HelpHere = { surface: 'project' };

/** How a turn ended for its answer to cite Help: with the model's words, never stopped or failed (#5810). */
const ANSWERED: ReadonlySet<string> = new Set(['completed', 'partial', 'no-changes']);

/**
 * The Studio Help a finished turn's answer was given from (#5815), under it in the editor's chat. Only a turn that ended
 * with its answer cites any, as stored, and not one a live session's guest asked for or one History holds as undone;
 * a row or its action does anything only while the conversation it is in is still the one on screen.
 */
export function AnswerSources({ m, reverted = false }: { m: ChatMessage; reverted?: boolean }) {
  const conversationId = useStore((s) => s.conversation?.id ?? null);
  const still = useCallback(() => !!conversationId && getState().conversation?.id === conversationId, [conversationId]);
  const r = m.result;
  if (!r || m.guest || reverted || !ANSWERED.has(r.status) || !conversationId) return null;
  return <HelpSources sources={r.helpSources} here={PROJECT} still={still} />;
}
