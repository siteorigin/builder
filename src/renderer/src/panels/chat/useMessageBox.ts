import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ConversationSummary } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { api, getState, saveSettings, toast, selectChatDraft, toastWithId, dismissToast } from '../../store';
import { onlyChatReferences, shownDraft, type MentionOption } from '../../lib/chatMentions';
import { sizeToFit } from './layout';
import { useMentionBox } from './Mentions';
import { useDictationState } from './Dictation';
import { ComposerDictation, type DictatedRange } from '../../lib/dictation/composer';
import { joinDictated } from '../../lib/dictation/commands';
import { startDictation } from '../../lib/dictation/session';
import { CorrectionLearner } from '../../lib/dictation/learning';
import { correctionKnown, dictationNow, saveCorrection } from '../../lib/dictation/words';
import { DEFAULT_DICTATION_SETTINGS } from '@shared/dictation';
import type { ChatState } from './useChatState';
import type { ChatRun } from './useChatRun';

/**
 * What the message box shows: the draft with its mentions named, dictation into it, and the conversations an `@` can
 * name.
 */
export function useMessageBox(chat: { state: ChatState; run: ChatRun }) {
  const { conversation, draft, snap, aiOpen, taRef, setMentionShut } = chat.state;
  const { asking, askingKey, answerText } = chat.run;

  const composerText = asking ? answerText : draft;
  // The shortcuts preview a prefix in the box, never a sendable or saved draft. Typing or picking a row makes
  // it an ordinary edit. Leaving the box or pressing Escape before that leaves the conversation empty.
  const [menuPrefix, setMenuPrefix] = useState<'' | '@' | '/'>('');
  const boxDraft = draft || menuPrefix;
  useEffect(() => setMenuPrefix(''), [conversation?.id, askingKey, aiOpen, draft]);
  // The box shows each mention in the draft by its name (#4187), and reads each edit back onto the draft.
  // The project a copy's mentions name items in: its folder and projectId, as an editor copy is told apart (lib/clipboard),
  // so a copy pastes back into the same project after it is opened again, and into no other.
  const mentionBox = useMentionBox(boxDraft, conversation?.id, snap ? `${snap.dir}\n${snap.state.manifest?.projectId ?? ''}` : null);
  const boxText = asking ? answerText : mentionBox.shown.text;
  const needsInstructions = !asking && onlyChatReferences(mentionBox.shown);
  /**
   * Dictation into the message (#4536): the composer's microphone. Its words are written as the author's own edits of
   * the box (each one step of its Undo), and what is still being said is only painted at the caret. The edits it
   * makes read the box and the draft as they are when its words arrive, through `dictationEdits`.
   */
  const dictationEdits = useRef<{
    write: (make: (before: string, after: string) => string) => DictatedRange | null;
    erase: (range: DictatedRange) => boolean;
    before: () => string;
    submit: () => void;
    submitNow: () => void;
  } | null>(null);
  /** Dictation is writing into the box: the edit is not the author's own. */
  const dictationWriting = useRef(false);
  /**
   * The draft as dictation's last edit left it, and where its words ended: the place for the next ones while the box
   * has yet to show that draft, and the proof that nothing else has changed the draft since (`scratch that`).
   */
  const dictatedTo = useRef<{ draft: string; at: number; pending: boolean } | null>(null);
  /** The interim words put away by a click in the box, so what is clicked is the box's own words where they are. */
  const [interimHidden, setInterimHidden] = useState<string | null>(null);
  const [dictation] = useState(
    () =>
      new ComposerDictation({
        start: (handlers, signal, tier) => startDictation(handlers, signal, { previews: true, tier }),
        status: () => api.dictation.status(),
        download: (tier) => api.dictation.download(tier),
        onModels: (cb) => api.on('dictation:models', cb),
        tier: () => getState().settings?.dictation.tier ?? DEFAULT_DICTATION_SETTINGS.tier,
        words: dictationNow,
        write: (words, keepCase) => dictationEdits.current?.write((before, after) => joinDictated(before, words, after, keepCase)) ?? null,
        writeBreak: (text) => dictationEdits.current?.write(() => text) ?? null,
        erase: (range) => dictationEdits.current?.erase(range) ?? false,
        before: () => dictationEdits.current?.before() ?? '',
        submit: () => dictationEdits.current?.submit(),
        toast: (text, kind, action) => toast(text, kind, action),
        switchToFast: () => {
          void saveSettings({ dictation: { tier: 'fast' } }).catch((e: unknown) =>
            toast(`The Fast model couldn’t be chosen: ${(e as Error)?.message ?? e}`, 'error')
          );
          void api.dictation.status().then(
            (s) => s.models.fast.state !== 'ready' && s.models.fast.state !== 'downloading' && void api.dictation.download('fast'),
            () => {}
          );
        }
      })
  );
  useEffect(() => () => dictation.dispose(), [dictation]);
  /**
   * Corrections of dictated words (#4537): told every change to the box's text as it shows it, dictation's and the
   * author's, it offers one made by hand to a phrase within a minute of it being dictated as a toast, to save to the
   * vocabulary.
   */
  const [learner] = useState(
    () =>
      new CorrectionLearner({
        offer: (c) => {
          const id = toastWithId(`Dictation heard “${c.heard}”. Save “${c.word}” to your dictation vocabulary?`, 'info', {
            label: 'Save correction',
            run: () => void saveCorrection(c)
          });
          return () => dismissToast(id);
        },
        known: (c) => correctionKnown(c, dictationNow()),
        current: () => ({ scope: getState().conversation?.id ?? '', text: shownDraft(selectChatDraft(getState())).text })
      })
  );
  useEffect(() => () => learner.dispose(), [learner]);
  // Another conversation, project or question, or the AI column closed: what was being dictated was for the message
  // that was in front of them.
  useEffect(() => {
    dictation.cancel();
    learner.reset();
  }, [dictation, learner, conversation?.id, askingKey, snap?.workspaceKey, aiOpen]);
  const dictationState = useDictationState(dictation);
  // An `@` put away with Escape belongs to the message it was typed in: a message sent or cleared, or another
  // conversation, starts with the menu ready again.
  useEffect(() => setMentionShut(null), [conversation?.id]);
  useEffect(() => {
    if (!draft) setMentionShut(null);
  }, [draft]);
  /** Where the caret goes once the box shows text the draft was given rather than typed (an item written in from the `@`
   *  menu without the box's own edit, or a token typed out in full, which then shows by its name): set in the same
   *  commit as the text, so no key typed straight after lands anywhere else. Both in the box's text. */
  const caretAfterPick = useRef<{ text: string; caret: number } | null>(null);
  useLayoutEffect(() => {
    const want = caretAfterPick.current;
    const ta = taRef.current;
    if (!want || !ta || ta.value !== want.text) return;
    caretAfterPick.current = null;
    if (document.activeElement !== ta) ta.focus();
    ta.setSelectionRange(want.caret, want.caret);
    sizeToFit(ta);
  });
  /** The last `@` menu worked out, kept while nothing it depends on changes (the arrows only move its highlight). */
  const mentionMemo = useRef<{
    state: ProjectState | null;
    query: string;
    pageId: string | null;
    text: string;
    threads: ConversationSummary[] | undefined;
    rows: MentionOption[];
  }>({
    state: null,
    query: '',
    pageId: null,
    text: '',
    threads: undefined,
    rows: []
  });
  /**
   * The project's conversations an `@` can name (#5174), listed with their branches' designs once for each `@` the author
   * types: by the project's opening, the open thread and where the `@` is, so a reply for another is never shown.
   */
  const [mentionThreads, setMentionThreads] = useState<{ key: string; list: ConversationSummary[] } | null>(null);
  /** The listing the `@` being typed wants (set by `useBoxMenus` as it works out the menu), and the one last asked for. */
  const threadsWanted = useRef<string | null>(null);
  const threadsAsked = useRef<{ key: string } | null>(null);
  useEffect(() => {
    const key = threadsWanted.current;
    // An `@` put away lets go of its listing: the next one lists them afresh, deleted and new ones as they are then.
    if (!key) {
      threadsAsked.current = null;
      if (mentionThreads) setMentionThreads(null);
      return;
    }
    if (threadsAsked.current?.key === key) return;
    // Only the latest asking is shown, even one for the same `@` asked again.
    const asked = { key };
    threadsAsked.current = asked;
    // What an earlier asking listed is let go of too: the new one lists them as they are now.
    if (mentionThreads) setMentionThreads(null);
    void api.ai
      .conversations({ design: true })
      .then((r) => {
        if (threadsAsked.current === asked && Array.isArray(r?.list)) setMentionThreads({ key, list: r.list });
      })
      // Without the list the menu names the project's items alone.
      .catch(() => {});
  });
  /** What a conversation chip of a sent message does (#5174), read when it is pressed: set once `show` is. */
  const openNamedRef = useRef<(id: string) => void>(() => {});
  const openNamed = useCallback((id: string) => openNamedRef.current(id), []);

  return {
    composerText,
    menuPrefix,
    setMenuPrefix,
    boxDraft,
    mentionBox,
    boxText,
    needsInstructions,
    dictationEdits,
    dictationWriting,
    dictatedTo,
    interimHidden,
    setInterimHidden,
    dictation,
    learner,
    dictationState,
    caretAfterPick,
    mentionMemo,
    mentionThreads,
    threadsWanted,
    openNamedRef,
    openNamed
  };
}

export type MessageBox = ReturnType<typeof useMessageBox>;
