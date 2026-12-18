import { createPortal } from 'react-dom';
import { KeyRound } from 'lucide-react';
import { TurnForkContext } from './chat/TurnFork';
import { TurnDirectionsContext } from './chat/DesignDirections';
import { ChatGuideDialog } from './chat/ChatGuide';
import { OpenConversationContext } from './chat/Mentions';
import { useChatState } from './chat/useChatState';
import { useChatModel } from './chat/useChatModel';
import { useChatShortcuts } from './chat/useChatShortcuts';
import { useChatRun } from './chat/useChatRun';
import { useMessageBox } from './chat/useMessageBox';
import { useChatRecipient } from './chat/useChatRecipient';
import { useChatLayout } from './chat/useChatLayout';
import { useChatAnnouncements } from './chat/useChatAnnouncements';
import { useStarters } from './chat/useStarters';
import { useConversationTree } from './chat/useConversationTree';
import { messageTarget } from './chat/messageTarget';
import { runStripParts } from './chat/runStripParts';
import { useScopeChip } from './chat/useScopeChip';
import { useModelMenu } from './chat/useModelMenu';
import { useBoxRequests } from './chat/useBoxRequests';
import { answersAndFiles } from './chat/answersAndFiles';
import { useBoxMenus } from './chat/useBoxMenus';
import { useChatSend } from './chat/useChatSend';
import { useChatQueue } from './chat/useChatQueue';
import { useConversationMoves } from './chat/useConversationMoves';
import { useTurnActions } from './chat/useTurnActions';
import { useComposerActions } from './chat/useComposerActions';
import { ChatHead } from './chat/ChatHead';
import { ChatLog } from './chat/ChatLog';
import { ChatNotices } from './chat/ChatNotices';
import { QuestionCard } from './chat/QuestionCard';
import { Composer } from './chat/Composer';
import { AiSetup } from './chat/AiSetup';
import { RecoveryActions } from './chat/RecoveryActions';
import './Chat.css';

export { Md } from './chat/Markdown';
export { PHASE, StripParts, outcome } from './chat/turn';
export { openFrom, scopeOf, selectsPart, boundaryOf, widenNoteFor } from './chat/scope';
export { measureQuestion, markScrolled, FOLLOW_PX, sizeToFit } from './chat/layout';
export { Locations, openLocation, openChange } from './chat/Locations';

/**
 * The AI panel. Each step below reads the ones before it, so they are called in this order; what they work out is drawn
 * by the views at the end. A new piece of the panel goes in the step it belongs to, not here.
 */
export function Chat() {
  const state = useChatState();
  const model = useChatModel({ state });
  const shortcuts = useChatShortcuts({ state, model });
  const run = useChatRun({ state, model });
  const box = useMessageBox({ state, run });
  const recipient = useChatRecipient({ state, model, run });
  const layout = useChatLayout({ state, model, run });
  useChatAnnouncements({ state, model, run, recipient });
  const starters = useStarters({ state, model });
  const tree = useConversationTree({ state, model, box });
  const { snap } = state;
  if (!snap) return null;
  const target = messageTarget({ snap, state, model, run, recipient, starters });
  const strip = runStripParts({ state, model, run, recipient, target });
  const scopeChip = useScopeChip({ state, starters, target });
  const models = useModelMenu({ state, model, recipient, strip });
  const requests = useBoxRequests({ snap, state, model, run, box, tree, target, scopeChip });
  const files = answersAndFiles({ state, model, run, starters, target });
  const menus = useBoxMenus({ snap, state, model, run, box, tree, target });
  const delivery = useChatSend({ snap, state, model, shortcuts, run, recipient, tree, target, models, requests });
  const followUps = useChatQueue({ snap, state, model, run, recipient, target, requests, delivery });
  const moves = useConversationMoves({ snap, state, model, shortcuts, box, recipient, starters, tree });
  const turns = useTurnActions({ state, model, recipient, target, delivery, moves });
  const composer = useComposerActions({
    state,
    model,
    shortcuts,
    run,
    box,
    recipient,
    target,
    requests,
    files,
    menus,
    delivery,
    followUps,
    moves
  });

  const {
    variationsMenu,
    askOnly,
    requestsUnavailable,
    draftFirst,
    guideOpen,
    setGuideOpen,
    attachMenu,
    scopeMenu,
    modeMenu,
    modelMenu,
    setupMenu,
    setupId,
    aiSetup,
    conversation,
    announce,
    elsewhereNote,
    focusComposer
  } = state;
  const { recovery, provider, configured, anyConnected, settingUp, freeTier, msgs } = model;
  const { chatRoot } = shortcuts;
  const { asking } = run;
  const { openNamed } = box;
  const { headroomId } = recipient;
  const { turnForks, turnDirections } = tree;
  const { privacyLead } = target;
  const { openSettings, openSetup, openProviderSettings, useFreeTier, connectedModelButton } = models;
  const { changedTarget } = requests;
  const { chipPopover } = menus;
  const { draftLink } = moves;
  /** The setup shows under the conversation, not in an empty chat's log. */
  const setupStrip = settingUp && !requestsUnavailable && !asking && msgs.length > 0;
  const body = (
    // Marked while a question waits (its card below), so the stylesheet need not ask with `:has()` at every change.
    <div className={`chat${asking ? ' asking' : ''}${setupStrip ? ' setting-up' : ''}`} ref={chatRoot}>
      <ChatHead snap={snap} state={state} model={model} run={run} recipient={recipient} tree={tree} moves={moves} composer={composer} />
      <ChatLog
        snap={snap}
        state={state}
        model={model}
        shortcuts={shortcuts}
        run={run}
        recipient={recipient}
        layout={layout}
        starters={starters}
        tree={tree}
        target={target}
        scopeChip={scopeChip}
        models={models}
        moves={moves}
        turns={turns}
      />
      <ChatNotices
        state={state}
        model={model}
        run={run}
        recipient={recipient}
        target={target}
        strip={strip}
        models={models}
        files={files}
        followUps={followUps}
        moves={moves}
      />
      <QuestionCard state={state} model={model} run={run} strip={strip} files={files} />
      {!asking && changedTarget?.notice}
      {askOnly && msgs.length > 0 && <p className="chat-byok-note">New messages aren’t saved in this read-only project.</p>}
      {!requestsUnavailable && (configured || asking || draftFirst) ? (
        <Composer
          snap={snap}
          state={state}
          model={model}
          run={run}
          box={box}
          recipient={recipient}
          target={target}
          strip={strip}
          scopeChip={scopeChip}
          models={models}
          requests={requests}
          files={files}
          menus={menus}
          delivery={delivery}
          followUps={followUps}
          composer={composer}
        />
      ) : null}
      {/* Where the page goes, before the first message: one quiet line under the box it is about, which the box names as
          its description. What is sent of files and images is the Attach files menu's and App settings' to say. */}
      {!requestsUnavailable && (configured || draftFirst) && !asking && msgs.length === 0 && privacyLead && (
        <p className="chat-privacy chat-footnote" id={`${headroomId}-privacy`}>
          {privacyLead}
        </p>
      )}
      {/* Outside the composer, so its presses never reach the composer's own (which put the caret in the message). */}
      {chipPopover}
      {requestsUnavailable && snap.readOnly && msgs.length > 0 && (
        <div className="chat-connect" role="status">
          <span>AI requests unavailable. {snap.readOnly.reason}</span>
        </div>
      )}
      {!requestsUnavailable && !configured && !asking && msgs.length > 0 && (
        <div className="chat-connect">
          {recovery ? (
            <>
              <span role="status">{recovery.text}</span>
              <RecoveryActions className="chat-connect-actions" small recovery={recovery} onOpen={openSetup} onGone={focusComposer}>
                {connectedModelButton(!recovery.action, true)}
              </RecoveryActions>
            </>
          ) : anyConnected ? (
            <>
              <span>{provider?.label ?? 'This chat’s provider'} isn’t set up. Choose another model for this chat, or set it up again.</span>
              <span className="chat-connect-actions">
                {connectedModelButton(true, true)}
                <button className="btn btn-sm" onClick={() => (provider ? openProviderSettings(provider.id) : openSettings())}>
                  <KeyRound /> {provider ? `Reconnect ${provider.label}` : 'Connect'}
                </button>
              </span>
            </>
          ) : (
            <>
              <span>Connect an AI provider to continue this conversation.</span>
              <AiSetup
                ref={aiSetup}
                id={setupId}
                freeTier={freeTier}
                primary
                onUseFree={useFreeTier}
                onOwnKey={openSettings}
                resetKey={conversation?.id}
              />
            </>
          )}
          {draftLink}
        </div>
      )}
      {attachMenu.node}
      {scopeMenu.node}
      {modeMenu.node}
      {modelMenu.node}
      {setupMenu.node}
      {variationsMenu.node}
      {guideOpen && <ChatGuideDialog topic={guideOpen} onClose={() => setGuideOpen(false)} />}
      {createPortal(
        <div className="sr-only" role="status" aria-live="polite">
          {announce}
        </div>,
        document.body
      )}
      {createPortal(
        <div className="sr-only" role="status" aria-live="polite" data-testid="elsewhere-question-note">
          {elsewhereNote}
        </div>,
        document.body
      )}
    </div>
  );
  // A conversation chip in the messages opens the conversation it names (#5174).
  return (
    <OpenConversationContext.Provider value={openNamed}>
      <TurnForkContext.Provider value={turnForks}>
        <TurnDirectionsContext.Provider value={turnDirections}>{body}</TurnDirectionsContext.Provider>
      </TurnForkContext.Provider>
    </OpenConversationContext.Provider>
  );
}
