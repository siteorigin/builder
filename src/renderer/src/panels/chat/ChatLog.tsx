import { Fragment, useLayoutEffect } from 'react';
import { ArrowDown, CircleAlert, FileText, GitBranch, Globe, KeyRound, MousePointerClick, Settings2 } from 'lucide-react';
import { setChatDraft, useStore } from '../../store';
import { CompactionMarker } from './ContextMeter';
import { openDesignVariations } from '../../lib/actions';
import { reviewEntryId } from '../../lib/result';
import { chatBusy } from '../../lib/chatQuestions';
import { previousUser } from './turn';
import { sizeToFit, FOLLOW_PX, RevealContext, FindContext } from './layout';
import { TranscriptFindBar } from './TranscriptFind';
import { AiSetup } from './AiSetup';
import { RecoveryActions } from './RecoveryActions';
import { UserMessage, AssistantMessage } from './Messages';
import { WIDENED_SAY, type Starters } from './useStarters';
import type { OpenProject, ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatShortcuts } from './useChatShortcuts';
import type { ChatRun } from './useChatRun';
import type { ChatRecipient } from './useChatRecipient';
import type { ChatLayout } from './useChatLayout';
import type { ConversationTree } from './useConversationTree';
import type { MessageTarget } from './messageTarget';
import type { ScopeChip } from './useScopeChip';
import type { ModelMenu } from './useModelMenu';
import type { ConversationMoves } from './useConversationMoves';
import type { ChatTurns } from './useTurnActions';

/** The keys that scroll the log when it, or a control in it, has focus. */
const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '];

/** The log: the empty chat’s setup or starters, the turns, and the way back to the latest. */
export function ChatLog(chat: {
  snap: OpenProject;
  state: ChatState;
  model: ChatModelState;
  shortcuts: ChatShortcuts;
  run: ChatRun;
  recipient: ChatRecipient;
  layout: ChatLayout;
  starters: Starters;
  tree: ConversationTree;
  target: MessageTarget;
  scopeChip: ScopeChip;
  models: ModelMenu;
  moves: ConversationMoves;
  turns: ChatTurns;
}) {
  const { snap } = chat;
  const conversation = useStore((s) => s.conversation);
  const msgs = conversation?.messages ?? [];
  const {
    activeRunId,
    hasDraft,
    ctxChosen,
    askOnly,
    requestsUnavailable,
    askMode,
    setDraftBox,
    draftFirst,
    draftButton,
    setupId,
    aiSetup,
    logRef,
    taRef,
    following,
    lastTop,
    readerAt,
    dragging,
    jumping,
    opened,
    onUndoTurn,
    onReviewTurn,
    onContinueTurn,
    onRetryTurn,
    away,
    setAway,
    sending,
    setAnnounce,
    history,
    focusComposer
  } = chat.state;
  const { recovery, provider, configured, settingUp, freeTier, notReady } = chat.model;
  const { findOpen, findQuery, setFindQuery, findInput, findMatch, findHits, closeFind } = chat.shortcuts;
  const { runHere, waiting, asking, compactedAfter } = chat.run;
  const { pending, notice, noticeId, undoableId, resumable, retryable } = chat.recipient;
  const { byReader, readerScroll, keepEnd, jumpToLatest, reveal } = chat.layout;
  const { starterWidened, widenedHere, widen } = chat.starters;
  const { branched, comparing } = chat.tree;
  const { chosen, suggestions, starterWidens, remoteHost } = chat.target;
  const { scopeValue, scopeNow, editHeading, editDetail, pickMode } = chat.scopeChip;
  const { openSettings, openSetup, useFreeTier, connectedModelButton } = chat.models;
  const { draftLink } = chat.moves;
  const { continuesSite, modelShown, previousRequest, recoverable } = chat.turns;

  // useChatLayout handles all other changes, including opening a different conversation.
  // Follow text that reaches only the log before the browser can report a change in scroll.
  useLayoutEffect(() => {
    if (conversation !== chat.state.conversation && logRef.current) keepEnd(logRef.current);
  }, [conversation, chat.state.conversation, logRef, keepEnd]);

  return (
    <div className="chat-body">
      {findOpen && (
        <TranscriptFindBar
          input={findInput}
          query={findQuery}
          onQuery={setFindQuery}
          count={findHits.count}
          active={findHits.active}
          onNext={findHits.next}
          onPrevious={findHits.previous}
          onClose={closeFind}
        />
      )}
      <div
        className="chat-log"
        ref={logRef}
        role="log"
        aria-label="AI conversation"
        // The thread, message and run each piece belongs to, for a test to tell them apart (tests/driver/assistant.ts).
        data-conversation-id={conversation?.id}
        // With turns in it, a Tab stop, so the conversation scrolls from the keyboard (arrows, Page Up and Down); empty,
        // it holds nothing to read.
        tabIndex={msgs.length ? 0 : -1}
        // The reader's own scrolling: a wheel, a scroll key (Space only on the log itself, where it does not press a
        // button), a drag on the log rather than on a control in it, or keyboard focus moving into it.
        onWheel={(e) => {
          if (!e.ctrlKey) readerScroll(e.currentTarget, e.deltaY < 0);
        }}
        onKeyDown={(e) => {
          if (!e.defaultPrevented && SCROLL_KEYS.includes(e.key) && (e.key !== ' ' || e.target === e.currentTarget))
            readerScroll(e.currentTarget, ['ArrowUp', 'PageUp', 'Home'].includes(e.key) || (e.key === ' ' && e.shiftKey));
        }}
        onPointerDown={(e) => {
          if ((e.target as Element).closest('button, a, input, textarea, select, label, [role="button"]')) return;
          dragging.current = true;
          jumping.current = false;
        }}
        onFocus={(e) => {
          if (e.target !== e.currentTarget && e.target.matches(':focus-visible')) readerAt.current = performance.now();
        }}
        // A smooth jump has landed, or was cut short: the end it set out for may have moved on.
        onScrollEnd={(e) => {
          jumping.current = false;
          if (msgs.length > 0) keepEnd(e.currentTarget);
        }}
        // Busy while the AI works, so its updates are read once they settle rather than piece by piece. A pause for a
        // question is not busy: the author is the one to act, and the question and its answer box sit outside the log.
        aria-busy={chatBusy(runHere, waiting)}
        onScroll={(e) => {
          const el = e.currentTarget;
          // Scrolled, the conversation's row above draws its edge (Chat.css).
          el.toggleAttribute('data-scrolled', el.scrollTop > 0);
          const below = el.scrollHeight - el.scrollTop - el.clientHeight;
          const moved = el.scrollTop - Math.min(lastTop.current, el.scrollHeight - el.clientHeight);
          lastTop.current = el.scrollTop;
          if (below <= 1) jumping.current = false;
          // Moved up, by any means (wheel, key, scrollbar, assistive technology), the log leaves the end: a move up the
          // layout made is put back where the change is handled, before its event arrives. Moved down to near the end,
          // it follows again. Once the reader scrolls, what they opened is theirs to keep in view.
          if (moved < -1) {
            following.current = false;
            opened.current = null;
            // Scrolled back past the end, the reader stays put and Jump to latest appears.
            setAway(below >= FOLLOW_PX);
            return;
          }
          if (moved > 1) {
            if (byReader()) opened.current = null;
            if (below < FOLLOW_PX) following.current = true;
          }
          // A gap that opened under a log put at its end (a strip or card took height before this event was handled)
          // is closed, and a log brought back near its end is put there.
          if (msgs.length > 0) keepEnd(el);
          else setAway(false);
        }}
      >
        {requestsUnavailable && snap.readOnly && !msgs.length && (
          <div className="chat-empty">
            <div className="chat-empty-head">
              <h3>AI requests unavailable</h3>
              <p>{snap.readOnly.reason}</p>
            </div>
          </div>
        )}
        {!requestsUnavailable && msgs.length === 0 && (
          // Quiet on purpose: it sits beside the user's own site. It starts at the top of the log, where the first
          // request will land, so nothing jumps when one is sent. With a composer under it (`composing`), where the page
          // goes is said under the box (the footnote), in every state: ready, typing (the starters step aside), Ask, and
          // a draft written before a provider is connected.
          <div className={`chat-empty${configured || draftFirst ? ' composing' : ''}`}>
            {settingUp ? (
              // Nothing connected yet (#6137). Billing, undo, examples and turning AI
              // off are App settings' and the first reply's to say; what the free tier receives is said in its confirm step.
              <AiSetup
                ref={aiSetup}
                id={setupId}
                title="Set up the AI assistant"
                detail={
                  askOnly
                    ? 'This project is open read-only. Ask how it works, with free SiteOrigin AI or your own model.'
                    : 'Ask how your site works or describe a change, with free SiteOrigin AI or your own model.'
                }
                freeTier={freeTier}
                primary
                onUseFree={useFreeTier}
                onOwnKey={openSettings}
                onOffline={chat.model.offlineAvailable && !askOnly ? openSettings : undefined}
                resetKey={conversation?.id}
                after={
                  hasDraft &&
                  !draftFirst && (
                    <button
                      ref={draftButton}
                      type="button"
                      className="link-btn ai-setup-draft"
                      onClick={() => {
                        setDraftBox('manual');
                        focusComposer();
                      }}
                    >
                      Edit unsent draft
                    </button>
                  )
                }
              />
            ) : (
              <>
                {/* A local model that failed its check leads with the problem, not with what the panel could do. */}
                {!notReady && (
                  <div className="chat-empty-head">
                    <h3>
                      {recovery
                        ? recovery.busy
                          ? 'Getting your model ready'
                          : 'Local model unavailable'
                        : !configured
                          ? 'Choose another model'
                          : askMode
                            ? 'Ask how your site works'
                            : editHeading}
                    </h3>
                    <p role={recovery ? 'status' : undefined}>
                      {recovery?.text ??
                        (!configured
                          ? `${provider?.label ?? 'The provider picked for this conversation'} isn’t set up. Another provider is.`
                          : askMode
                            ? askOnly
                              ? 'This project is open read-only. New questions and answers won’t be saved.'
                              : 'The AI answers without changing anything.'
                            : editDetail)}
                    </p>
                    {configured && !askOnly && (
                      <button type="button" className="link-btn" onClick={() => pickMode(askMode ? 'edit' : 'ask')}>
                        {askMode ? 'Switch to Edit' : 'Ask without making changes'}
                      </button>
                    )}
                    {draftLink}
                  </div>
                )}
                {recovery ? (
                  <RecoveryActions className="chat-connect-start" recovery={recovery} onOpen={openSetup} onGone={focusComposer}>
                    {connectedModelButton(!recovery.action)}
                  </RecoveryActions>
                ) : !configured ? (
                  <div className="chat-connect-start">
                    {/* Another provider is set up already: switching to it is the way on, and leads; Settings follows. */}
                    {connectedModelButton(true)}
                    <button className="btn" onClick={openSettings}>
                      <KeyRound /> Connect a provider
                    </button>
                  </div>
                ) : notReady ? (
                  <div className="chat-not-ready" role="status">
                    <div className="scope-note danger">
                      <CircleAlert />
                      <span>
                        <strong>
                          {notReady.stage === 'chat'
                            ? `Your ${remoteHost ? 'remote' : 'local'} model did not answer.`
                            : `Can't use your ${remoteHost ? 'remote' : 'local'} model server.`}
                        </strong>{' '}
                        {notReady.message}
                      </span>
                    </div>
                    <button className="btn btn-primary" onClick={openSettings}>
                      <Settings2 /> Open AI settings
                    </button>
                  </div>
                ) : (
                  // Starters prefill an empty composer; once you have written something they step aside rather than replace it.
                  conversation &&
                  suggestions.length > 0 && (
                    <div className="suggestions" role="group" aria-labelledby="chat-starters-label">
                      {/* Says what a starter does, since many chats send one at a click: here it only fills the box. */}
                      <p className="suggestions-label" id="chat-starters-label">
                        Choose one to fill the message box
                      </p>
                      {suggestions.slice(0, 3).map((s, i) => {
                        // A starter that will widen the chip says so on its card, before it is pressed.
                        const widensNow = starterWidens(s.kind) && chosen !== 'site';
                        return (
                          <button
                            key={s.text}
                            className="suggestion"
                            data-kind={s.kind}
                            aria-describedby={widensNow ? `chat-starter-${i}-scope` : undefined}
                            onClick={() => {
                              // A starter about another page, a new page or the whole site needs more than this page, so it
                              // widens the chip to Whole site, where the change shows before anything is sent.
                              if (widensNow) {
                                starterWidened.current.set(conversation.id, ctxChosen.scope);
                                widenedHere.current = conversation.id;
                                widen();
                                setAnnounce(WIDENED_SAY);
                              }
                              setChatDraft(conversation.id, s.text);
                              requestAnimationFrame(() => {
                                sizeToFit(taRef.current);
                                taRef.current?.focus();
                              });
                            }}
                          >
                            {/* What the starter works on, in the scope chip's own glyph: the page, the element, or the whole site
                                for one that widens the chip. */}
                            {starterWidens(s.kind) ? (
                              <Globe aria-hidden="true" />
                            ) : s.kind === 'selection' ? (
                              <MousePointerClick aria-hidden="true" />
                            ) : s.kind === 'page' ? (
                              <FileText aria-hidden="true" />
                            ) : (
                              (scopeNow?.icon ?? <FileText aria-hidden="true" />)
                            )}
                            <span className="suggestion-body">
                              <span className="suggestion-text">{s.text}</span>
                              {/* Its description, not part of its name: the button is named by what it fills in. */}
                              {widensNow && (
                                <span className="suggestion-scope" id={`chat-starter-${i}-scope`} aria-hidden="true">
                                  Switches to Whole site
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )
                )}
              </>
            )}
          </div>
        )}
        <RevealContext.Provider value={reveal}>
          <FindContext.Provider value={findMatch}>
            {msgs.map((m, i) => (
              <Fragment key={m.id}>
                {m.role === 'user' ? (
                  <UserMessage
                    m={m}
                    previous={previousRequest[i]}
                    keepCaption={recoverable(msgs[i + 1]) || (i > 0 && msgs[i - 1].id === conversation?.lineage?.throughMessageId)}
                  />
                ) : (
                  <AssistantMessage
                    m={m}
                    modelChanged={modelShown.has(m.id)}
                    live={m.runId === activeRunId && runHere}
                    awaiting={waiting}
                    undoable={m.id === undoableId}
                    reviewEntry={reviewEntryId(m, history, m.id === undoableId)}
                    latest={i === msgs.length - 1}
                    // Edit and try again puts a request back in the box, which waits until the current run is over.
                    canCompose={configured && !requestsUnavailable && (!askOnly || !!m.result?.ask) && !pending && !sending}
                    asking={asking}
                    onUndo={onUndoTurn}
                    onReview={onReviewTurn}
                    continueNote={configured && notice ? noticeId : undefined}
                    onContinue={m.id === resumable && !sending && configured ? onContinueTurn : undefined}
                    // Continue sends the request it carries on with that request's own reach: said beside it when it is the
                    // whole site and the composer, below it, now says less.
                    continueReach={
                      m.id === resumable && scopeValue !== 'site' && scopeValue !== 'wide' && continuesSite(m, previousUser(msgs, i))
                        ? 'carries on across the whole site'
                        : undefined
                    }
                    onRetry={m.id === retryable && !sending && configured ? onRetryTurn : undefined}
                  />
                )}
                {compactedAfter.has(m.id) && <CompactionMarker />}
                {m.id === conversation?.lineage?.throughMessageId && (
                  <div className="branch-start" data-branch-start={m.id}>
                    <GitBranch aria-hidden="true" /> This branch starts here
                    {branched && !comparing && (
                      <button className="link-btn" type="button" onClick={() => void openDesignVariations()}>
                        Compare designs
                      </button>
                    )}
                  </div>
                )}
              </Fragment>
            ))}
          </FindContext.Provider>
        </RevealContext.Provider>
      </div>
      {/* Its own row under the log rather than over it, so it never covers the turn being read. */}
      {away && msgs.length > 0 && (
        <div className="chat-jump-row">
          <button className="chat-jump" onClick={jumpToLatest}>
            <ArrowDown aria-hidden="true" /> Jump to latest
          </button>
        </div>
      )}
    </div>
  );
}
