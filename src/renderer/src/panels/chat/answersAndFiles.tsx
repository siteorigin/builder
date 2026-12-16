import { FileText, FolderOpen, ImagePlus } from 'lucide-react';
import { grantsWider, type ChatImageRef } from '@shared/api';
import { api, canvasTarget, getState, setState, shownRun, trackedRun as runTracked, toast } from '../../store';
import { attachableRef, attachImage, imagesFor, MAX_CHAT_IMAGES, withImages } from '../../lib/chatDrafts';
import { importAnswerImage, chooseImagesIntoChat } from '../../lib/chat-drop';
import { imageLabels, waitingQuestion, type WaitingQuestion } from '../../lib/chatQuestions';
import { attachTextFilesToChat } from '../../lib/chat-text-attach';
import { choosePageFolderIntoChat } from '../../lib/chat-page-folder';
import { withoutKey } from './withoutKey';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { Starters } from './useStarters';
import type { MessageTarget } from './messageTarget';

/** Files and images for the next message, and the answer to a waiting question, in words or with a picture. */
export function answersAndFiles(chat: {
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  starters: Starters;
  target: MessageTarget;
}) {
  const { conversation, images, taRef, setDroppingCount, setGuideOpen, attachMenu, announced, sayOnce, focusComposer } = chat.state;
  const { msgs } = chat.model;
  const { setAnswerBox, answering, answeredAt } = chat.run;
  const { narrowings, grantedAt, order } = chat.starters;
  const { st } = chat.target;

  // What a message can attach from Assets: its images and downloadable documents (#1924). A font file is attached by dropping it, not picked here.
  const attachable = Object.values(st.assets.assets)
    .flatMap((a) => {
      const ref = typeof a?.name === 'string' && a.kind !== 'font' ? attachableRef(a) : null;
      return ref ? [{ ...ref, name: a.name }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  /** Add a library image or document to the message (while there is room), or take it out again; the draft stays as it is. */
  const toggleImage = (id: string) => {
    if (!conversation) return;
    const all = getState().chatImages;
    const now = imagesFor(all, conversation.id);
    if (now.includes(id))
      setState({
        chatImages: withImages(
          all,
          conversation.id,
          now.filter((x) => x !== id)
        )
      });
    else {
      const r = attachImage(all, conversation.id, id);
      if (r.outcome === 'full')
        toast(`A message can carry up to ${MAX_CHAT_IMAGES} images and documents. Remove one from the message first.`, 'info');
      else setState({ chatImages: r.images });
    }
    focusComposer();
  };
  /** Choose text files from this computer to attach as source copy (#1925): read once, never imported into Assets. */
  const chooseCopy = (folder: boolean) => {
    if (!conversation) return;
    setDroppingCount((n) => n + 1);
    const request = folder
      ? choosePageFolderIntoChat(conversation.id)
      : attachTextFilesToChat(() => api.ai.chooseTextFiles(), conversation.id);
    void request
      // The composer is focused for them only while it shows their message, and nothing else has taken focus.
      .then(
        ({ added, to }) =>
          added &&
          to === getState().conversation?.id &&
          (document.activeElement === document.body || document.activeElement === taRef.current) &&
          focusComposer()
      )
      .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
  };
  /** Choose pictures from this computer for the message (#4189): imported into Assets as a drop is, then attached. */
  const chooseImages = () => {
    if (!conversation) return;
    setDroppingCount((n) => n + 1);
    void chooseImagesIntoChat(conversation.id)
      .then(
        ({ ids, to }) =>
          ids.length &&
          to === getState().conversation?.id &&
          (document.activeElement === document.body || document.activeElement === taRef.current) &&
          focusComposer()
      )
      .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
  };
  const addImages = (el: HTMLElement, focusLast = false) => {
    attachMenu.openAt(
      el,
      [
        { heading: 'Add to your message' },
        {
          label: 'Images from your computer…',
          icon: <ImagePlus />,
          description: 'Photos and pictures, added to Assets and attached',
          onSelect: chooseImages
        },
        {
          label: 'Text files…',
          icon: <FileText />,
          description: 'Markdown, text, CSV, TSV or JSON for the AI to read',
          onSelect: () => chooseCopy(false)
        },
        {
          label: 'Page folder…',
          icon: <FolderOpen />,
          description: 'Attach Markdown for a page or site and add pictures to Assets',
          onSelect: () => chooseCopy(true)
        },
        ...(attachable.length
          ? [
              { separator: true },
              { heading: 'From Assets' },
              // Two with the same name are told apart by their IDs, as the message names them; a document says what it is.
              ...imageLabels(attachable).map((i) => ({
                label: i.kind === 'document' ? `${i.label} (${i.format})` : i.label,
                checked: images.includes(i.assetId),
                toggle: true,
                onSelect: () => toggleImage(i.assetId)
              }))
            ]
          : []),
        { separator: true },
        { label: 'Browse in Assets…', onSelect: () => setState({ leftTab: 'assets' }) },
        // What is sent of files and images, at the control that sends them (#6137): the Chat guide's Context topic.
        { label: 'What happens to files and images…', onSelect: () => setGuideOpen('context') }
      ],
      'Attach files',
      { focusLast, above: true }
    );
  };
  /** Whether `q` can be answered with a picture: any question but one about scope or where forms send (#1968). */
  const takesImage = (q: WaitingQuestion | null): q is WaitingQuestion => !!q && !q.question.widen && !q.question.formRouting;
  /**
   * Whether `q` can be answered with an image added now, from the computer: never a live-session guest's, whose request
   * the host's own files never reach, nor a variation's, whose draft never sees the site's Assets (#5176,
   * Orchestrator.admitAnswerImage). A library image still answers it.
   */
  const takesNewImage = (q: WaitingQuestion | null): q is WaitingQuestion =>
    takesImage(q) && !msgs.find((m) => m.id === q.messageId)?.guest && runTracked(getState(), q.runId)?.target !== 'draft';
  /** Whether `q` is still the question the AI waits on, unanswered, in the project it was asked in. */
  const stillAsked = (q: WaitingQuestion, opening: string | undefined) => () => {
    const s = getState();
    // An answer already on its way (typed, or a choice) wins: the image is no longer wanted.
    if (answering.current === `${q.runId}:${q.question.id}`) return false;
    // The request that asked, whether or not it is the one holding the app (a question beside an edit, #5169).
    const run = runTracked(s, q.runId);
    if (!opening || s.snapshot?.workspaceKey !== opening || run?.status !== 'awaiting-input') return false;
    // With its thread on screen, the question shown must be this one; with another thread open, main decides (it refuses
    // an answer to any question but the one waiting), so a switch of thread never drops the image.
    return s.conversation?.id !== run.conversationId || waitingQuestion(s.conversation, q.runId, run.status)?.question.id === q.question.id;
  };
  /**
   * Answer `q` with an image added just now (#1968): dropped, pasted or chosen with the app's chooser, imported into
   * Assets beside the request that waits, then given as the answer while that question still waits.
   */
  const answerWithNewImage = (
    q: WaitingQuestion,
    add: (target: { runId: string; questionId: string }, still: () => boolean) => Promise<string | null>
  ) => {
    const still = stillAsked(q, getState().snapshot?.workspaceKey);
    // Never counted as a file being added to the next message: one abandoned for another answer holds nothing up.
    void add({ runId: q.runId, questionId: q.question.id }, still).then((id) => {
      if (!id || !still()) return;
      void answer(q, { assetId: id, name: '' }, false);
      if (document.activeElement === document.body || document.activeElement === taRef.current) focusComposer();
    });
  };
  /** The image menu while a question waits: a library image answers it in one click, or one added from the computer. */
  const answerImages = (el: HTMLElement, q: WaitingQuestion, focusLast = false) => {
    const library = imageLabels(attachable.filter((i) => i.kind !== 'document'));
    attachMenu.openAt(
      el,
      [
        { heading: 'Answer with an image' },
        ...library.map((i) => ({
          label: i.label,
          onSelect: () => {
            void answer(q, i, false);
            focusComposer();
          }
        })),
        ...(library.length && takesNewImage(q) ? [{ separator: true as const }] : []),
        ...(takesNewImage(q)
          ? [
              {
                label: 'Add an image from your computer…',
                onSelect: () => answerWithNewImage(q, (target, still) => importAnswerImage(undefined, target, still))
              }
            ]
          : [])
      ],
      'Answer with an image',
      { focusLast, above: true }
    );
  };

  /** Answer the waiting question, with a choice, an offered picture or the composer's text. Each question takes one answer. */
  const answer = async (q: WaitingQuestion, value: string | ChatImageRef, typed: boolean) => {
    const key = `${q.runId}:${q.question.id}`;
    if ((typeof value === 'string' && !value.trim()) || answering.current === key) return;
    answering.current = key;
    if (typed) answeredAt.current = Date.now();
    // Allowing the whole site holds for the rest of the conversation it was allowed in (#1412), unless the author has
    // narrowed it, or left the project, while the answer was on its way. A guest's turn widens that turn alone.
    const asked = getState().conversation;
    const grant =
      asked &&
      grantsWider(q.question, typeof value === 'string' ? value.trim() : null) &&
      !asked.messages.find((m) => m.id === q.messageId)?.guest
        ? { workspaceKey: getState().snapshot?.workspaceKey, conversationId: asked.id, at: narrowings.current.get(asked.id) ?? 0 }
        : null;
    // What is selected as it is allowed does not narrow the next edits (#2787). Noted before the answer goes, so
    // anything the author selects or chooses while it is on its way ends it.
    // Previewing, what stands is what Edit will select again.
    const { selection: picked, layerSet: pickedLayers, mode, previewReturn } = getState();
    const back = mode === 'preview' ? previewReturn : null;
    const standing = !grant
      ? null
      : picked
        ? canvasTarget(picked, pickedLayers)
        : back
          ? canvasTarget(back.ref, back.layers ?? null)
          : null;
    const noted =
      grant && Object.hasOwn(getState().chatSetAside, grant.conversationId) ? getState().chatSetAside[grant.conversationId] : null;
    if (grant && standing) setState({ chatSetAside: { ...getState().chatSetAside, [grant.conversationId]: standing } });
    const ok = await api.ai
      .answer(q.runId, q.question.id, typeof value === 'string' ? value.trim() : { assetId: value.assetId })
      .catch(() => false);
    if (
      ok &&
      grant &&
      grant.at === (narrowings.current.get(grant.conversationId) ?? 0) &&
      getState().snapshot?.workspaceKey === grant.workspaceKey
    ) {
      // Later than This page chosen before it in the same conversation, so that choice gives way (see pagePick).
      grantedAt.current.set(grant.conversationId, ++order.current);
      setState({ chatSiteGrants: { ...getState().chatSiteGrants, [grant.conversationId]: true } });
    }
    if (!ok) {
      // A refused answer puts back what an earlier Yes noted, unless the author has chosen again meanwhile.
      const aside = getState().chatSetAside;
      if (grant && standing && aside[grant.conversationId] === standing)
        setState({ chatSetAside: noted === null ? withoutKey(aside, grant.conversationId) : { ...aside, [grant.conversationId]: noted } });
      if (answering.current === key) {
        answering.current = null;
        answeredAt.current = 0;
      }
      // Refused while the same question still waits (the app could not deliver it): say so, and keep the text.
      const s = getState();
      const here = shownRun(s);
      if (waitingQuestion(s.conversation, here?.runId ?? null, here?.status ?? null)?.question.id === q.question.id)
        toast('Your answer could not be sent. Try again.', 'error');
      return;
    }
    // The typed answer is sent: clear it, unless more was typed meanwhile (that question is answered either way).
    if (typed) setAnswerBox((b) => (b.key === key ? { key, text: '' } : b));
    // Acknowledged only while the run is still going, so it never replaces the outcome if that arrived first.
    const after = getState();
    if (!after.conversation?.messages.some((x) => x.runId === q.runId && x.result) && !announced.current.has(`${q.runId}:done`))
      sayOnce(`${key}:answered`, 'Answer sent. The AI is continuing.');
  };
  /** A library image or document as its chip shows it, by its name in the library now (or its ID once it has gone). */
  const chipRef = (id: string): ChatImageRef => {
    const ref = Object.hasOwn(st.assets.assets, id) ? attachableRef(st.assets.assets[id]) : null;
    return ref
      ? { ...ref, name: (typeof st.assets.assets[id].name === 'string' && st.assets.assets[id].name.trim()) || id }
      : { assetId: id, name: id };
  };

  return { attachable, addImages, takesImage, takesNewImage, answerWithNewImage, answerImages, answer, chipRef };
}

export type AnswersAndFiles = ReturnType<typeof answersAndFiles>;
