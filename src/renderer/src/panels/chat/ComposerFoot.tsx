import { ArrowUp, Camera, Clock, ImagePlus, KeyRound, Paperclip, Shuffle } from 'lucide-react';
import { saveSettings, setState, toast } from '../../store';
import { startRegionCapture } from '../../lib/canvas-capture';
import { recipientText } from '../../lib/chatRecipient';
import type { AutoCompactThreshold } from '@shared/context-usage';
import { ContextMeter } from './ContextMeter';
import { Tooltip } from '../../components/Tooltip';
import { Segmented, SwitchRow } from '../../components/ui';
import { DictationBar, DictationButton } from './Dictation';
import type { OpenProject, ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { MessageBox } from './useMessageBox';
import type { ChatRecipient } from './useChatRecipient';
import type { MessageTarget } from './messageTarget';
import type { ModelMenu } from './useModelMenu';
import type { BoxRequests } from './useBoxRequests';
import type { AnswersAndFiles } from './answersAndFiles';
import type { ChatDelivery } from './useChatSend';
import type { ChatQueueActions } from './useChatQueue';
import type { ComposerActions } from './useComposerActions';

/** The row under the text: the model, the context meter, what can be attached, and Send or what stands in for it. */
export function ComposerFoot(chat: {
  snap: OpenProject;
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  box: MessageBox;
  recipient: ChatRecipient;
  target: MessageTarget;
  models: ModelMenu;
  requests: BoxRequests;
  files: AnswersAndFiles;
  delivery: ChatDelivery;
  followUps: ChatQueueActions;
  composer: ComposerActions;
}) {
  const { snap } = chat;
  const {
    conversation,
    runStatus,
    keeping,
    draft,
    chatVariations,
    variationsMenu,
    askMode,
    settings,
    draftBox,
    setDraftBox,
    draftButton,
    logRef,
    dropping,
    attachMenu,
    setupMenu,
    sending,
    switching,
    clearingHistory,
    focusComposer
  } = chat.state;
  const { configured, deviceThinking } = chat.model;
  const { runHere, running, queuedHere, anyRun, waiting, asking, meterReplay, compacting, answerText } = chat.run;
  const { dictation, dictationState } = chat.box;
  const { next } = chat.recipient;
  const { forecast, meterOn, meterUsed } = chat.target;
  const { offersSetup, connectToSend, modelButton } = chat.models;
  const { command, commandLabel, changedTarget } = chat.requests;
  const { attachable, addImages, takesImage, takesNewImage, answerImages, answer } = chat.files;
  const { compactConversation, hasShots, send, advice } = chat.delivery;
  const { queueDraft, steering, steerDraft } = chat.followUps;
  const { runCommand, canFanOut, steerWhy, canSteer, followUpKeys, keyHint } = chat.composer;

  return (
    <>
      {followUpKeys && keyHint}
      {deviceThinking && !asking && !command && (
        <div className="composer-thinking">
          <SwitchRow
            label={chat.model.routed ? 'Local thinking' : 'Thinking'}
            info={
              chat.model.routed
                ? 'When Automatic chooses a downloaded model, it can reason before replying. This may take longer. Online models are unaffected.'
                : 'The local model can reason before it replies, which may take longer. Studio remembers this choice for both on-device models.'
            }
            checked={deviceThinking.enabled}
            onChange={deviceThinking.choose}
            disabled={sending || switching || running}
          />
        </div>
      )}
      {advice && !asking && (
        <div className="composer-advice">
          <div className="composer-advice-choice">
            <span>Design advice</span>
            <Segmented<'off' | 'low' | 'high'>
              label="GPT-6.3 Astra design advice for this edit"
              value={advice.level}
              locked={sending || switching}
              options={[
                { value: 'off', label: 'Off', title: 'Keep this edit on this computer' },
                { value: 'low', label: 'Low', title: 'Review one design question for OpenAI', disabled: !advice.saved },
                { value: 'high', label: 'High', title: 'Review up to three design questions for OpenAI', disabled: !advice.saved }
              ]}
              onChange={advice.choose}
            />
          </div>
          {!advice.saved ? (
            <button type="button" className="link-btn" onClick={() => chat.models.openProviderSettings('openai')}>
              Set up an OpenAI key for optional advice
            </button>
          ) : advice.level !== 'off' ? (
            <span>
              For this edit, GPT-6.3 Astra can advise on complex designs. Review{' '}
              {advice.level === 'low' ? 'one question' : 'up to three questions'} and any full project files before sending. OpenAI bills
              your saved key.
            </span>
          ) : null}
        </div>
      )}
      <div className="composer-foot">
        {!asking && !configured && draftBox === 'manual' && <span className="composer-connect-note">Draft only</span>}
        {!asking && configured && modelButton}
        {asking || followUpKeys ? <span className="grow" /> : keyHint}
        {!asking && meterOn && conversation && (
          <ContextMeter
            used={meterUsed}
            total={meterOn.tokens}
            assumed={meterOn.assumed}
            model={forecast?.model ?? (next ? recipientText(next) : 'the model')}
            conversationId={conversation.id}
            compacting={compacting}
            compactBlocked={
              anyRun || sending || clearingHistory
                ? 'Available when the AI finishes.'
                : snap.readOnly
                  ? 'Not available while this project is open read-only.'
                  : !meterReplay.compactable
                    ? 'There’s nothing older in this conversation to compact yet.'
                    : null
            }
            onCompact={() => void compactConversation()}
            autoCompact={settings?.ai.autoCompact ?? null}
            onDevice={!!next?.onDevice}
            onAutoCompact={(autoCompact: AutoCompactThreshold | 'off') =>
              void saveSettings({ ai: { autoCompact } }).catch((e: unknown) =>
                toast(e instanceof Error && e.message ? e.message : 'Could not save the setting.', 'error')
              )
            }
          />
        )}
        {takesImage(asking) && (takesNewImage(asking) || attachable.some((i) => i.kind !== 'document')) && (
          // While a question waits, an image answers it (#1968): one from the library, or one added from the computer.
          <Tooltip label="Answer with an image">
            <button
              type="button"
              className="icon-btn sm composer-attach"
              aria-label="Answer with an image"
              {...attachMenu.triggerProps()}
              onClick={(e) => answerImages(e.currentTarget, asking)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                e.preventDefault();
                answerImages(e.currentTarget, asking, e.key === 'ArrowUp');
              }}
            >
              <ImagePlus />
            </button>
          </Tooltip>
        )}
        {!asking && (
          // Text files from this computer (#1925), and library images and documents in one click, by name and ID;
          // Assets is a click further for browsing.
          <Tooltip label="Attach files" state="Text files, a page or site folder, pictures or documents">
            <button
              type="button"
              className="icon-btn sm composer-attach"
              aria-label="Attach files"
              {...attachMenu.triggerProps()}
              onClick={(e) => addImages(e.currentTarget)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                e.preventDefault();
                addImages(e.currentTarget, e.key === 'ArrowUp');
              }}
            >
              <Paperclip />
            </button>
          </Tooltip>
        )}
        {!asking && !snap.readOnly && (
          // A region of the page on the canvas, captured for the AI (#4538): the picture stays out of Assets.
          <Tooltip label="Capture a screenshot" shortcut="captureScreenshot" state="Drag over the page on the canvas">
            <button
              type="button"
              className="icon-btn sm composer-attach"
              aria-label="Capture a screenshot of the canvas"
              onClick={() => startRegionCapture()}
            >
              <Camera />
            </button>
          </Tooltip>
        )}
        {!asking && conversation && <DictationButton dictation={dictation} state={dictationState} />}
        {!asking && !runHere && configured && !askMode && !snap.readOnly && (
          // Try variations (#5176): two or three takes on the request, each in a conversation of its own, tried on
          // drafts of this conversation's design while the site stays as it is.
          <Tooltip label="Try variations" state={chatVariations ? 'Your message is tried as variations' : undefined}>
            <button
              type="button"
              className={`icon-btn sm composer-variations${chatVariations ? ' active' : ''}`}
              aria-label="Try variations of this request"
              aria-pressed={chatVariations}
              disabled={switching || (!canFanOut && !chatVariations)}
              {...variationsMenu.triggerProps()}
              onClick={(e) =>
                variationsMenu.openAt(
                  e.currentTarget,
                  [
                    // A slash command, an empty message or a request in flight is never fanned out (#5400); the armed
                    // mode can still be cancelled then.
                    ...(canFanOut
                      ? [
                          { info: true, label: 'Each variation sends a separate AI request in its own branch.' },
                          ...(hasShots
                            ? [
                                {
                                  info: true,
                                  label:
                                    'Variations can’t be tried with screenshots attached. Remove them to try variations, or send as one request.'
                                }
                              ]
                            : []),
                          {
                            label: 'Try 2 variations',
                            icon: <Shuffle />,
                            disabled: hasShots,
                            onSelect: () => void send(undefined, undefined, { variations: 2 })
                          },
                          {
                            label: 'Try 3 variations',
                            icon: <Shuffle />,
                            disabled: hasShots,
                            onSelect: () => void send(undefined, undefined, { variations: 3 })
                          }
                        ]
                      : []),
                    ...(chatVariations
                      ? [
                          ...(canFanOut ? [{ separator: true }] : []),
                          { label: 'Send as one request instead', onSelect: () => setState({ chatVariations: null }) }
                        ]
                      : [])
                  ],
                  'Try variations'
                )
              }
            >
              <Shuffle />
            </button>
          </Tooltip>
        )}
        {command ? (
          <Tooltip label={commandLabel} state="Runs in the editor without sending a message to the AI">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              aria-label={commandLabel}
              disabled={switching}
              onClick={(e) => {
                if (e.detail > 1) return;
                dictation.cancel();
                runCommand(command);
              }}
            >
              Run
            </button>
          </Tooltip>
        ) : asking ? (
          <Tooltip label="Send answer">
            <button
              className="send-btn"
              disabled={!answerText.trim()}
              aria-label="Send answer"
              onClick={(e) => {
                // The second click of a double click would land on Send once the question is answered.
                if (e.detail > 1) return;
                void answer(asking, answerText, true);
                focusComposer();
              }}
            >
              <ArrowUp />
            </button>
          </Tooltip>
        ) : runHere ? (
          // While this conversation's request runs, the message is queued to go after it (#1998), or sent into it
          // to steer it (#4540).
          <>
            {/* Named in the tooltip while a narrow composer shows only the icons (#5304). */}
            <Tooltip
              clipped=".queue-btn-text"
              state={
                dropping
                  ? 'Available once the dropped files are added'
                  : 'Sends after this request succeeds. Switching conversations pauses the queue.'
              }
            >
              <button
                className="send-btn queue-btn"
                disabled={!draft.trim() || !!changedTarget || sending || steering || waiting || dropping}
                onClick={(e) => {
                  if (e.detail > 1) return;
                  dictation.cancel();
                  queueDraft();
                }}
              >
                <Clock aria-hidden="true" /> <span className="queue-btn-text">Queue</span>
              </button>
            </Tooltip>
            <Tooltip
              clipped=".queue-btn-text"
              state={
                waiting
                  ? 'Answer the question first'
                  : dropping
                    ? 'Available once the dropped files are added'
                    : runStatus === 'stopping' || keeping
                      ? 'The request is stopping'
                      : queuedHere
                        ? 'Available once this request starts'
                        : steerWhy
                          ? `Queue it instead. ${steerWhy}`
                          : 'Add to the current request at the AI’s next step'
              }
            >
              <button
                className="send-btn queue-btn steer-btn"
                disabled={!draft.trim() || !!changedTarget || sending || steering || dropping || !canSteer}
                onClick={(e) => {
                  if (e.detail > 1) return;
                  dictation.cancel();
                  void steerDraft();
                }}
              >
                <ArrowUp aria-hidden="true" /> <span className="queue-btn-text">Steer</span>
              </button>
            </Tooltip>
          </>
        ) : !configured && draftBox === 'manual' ? (
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Done editing draft"
            onClick={() => {
              setDraftBox(null);
              requestAnimationFrame(() => (draftButton.current ?? logRef.current)?.focus());
            }}
          >
            Done
          </button>
        ) : !configured ? (
          // Unfilled: the setup above the box holds the one filled button.
          <button
            className="btn btn-sm"
            {...(offersSetup ? setupMenu.triggerProps() : {})}
            onClick={(e) => connectToSend(e.currentTarget)}
            onKeyDown={(e) => {
              if (!offersSetup || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
              e.preventDefault();
              connectToSend(e.currentTarget, e.key === 'ArrowUp');
            }}
          >
            <KeyRound /> Connect to send…
          </button>
        ) : (
          <>
            <Tooltip
              label={chatVariations && !askMode ? 'Try 2 variations' : 'Send'}
              state={
                changedTarget
                  ? 'Choose where to apply this draft first'
                  : running
                    ? 'You can send once the request in the other conversation finishes'
                    : undefined
              }
            >
              <button
                className="send-btn"
                disabled={!draft.trim() || !!changedTarget || switching || running || sending || steering}
                aria-label={
                  running
                    ? 'Send (available when the other conversation’s request finishes)'
                    : chatVariations && !askMode
                      ? 'Try 2 variations'
                      : 'Send'
                }
                onClick={(e) => {
                  if (e.detail > 1) return;
                  dictation.cancel();
                  void send(undefined, undefined, chatVariations && !askMode ? { variations: 2 } : undefined);
                }}
              >
                <ArrowUp />
              </button>
            </Tooltip>
          </>
        )}
      </div>
      {/* While dictating (#4536): the microphone's waveform and what dictation is doing, under the composer. */}
      {!asking && <DictationBar dictation={dictation} state={dictationState} />}
    </>
  );
}
