import { Columns3, Plus } from 'lucide-react';
import { api, toast, openThread, afterEditsOpen, navigationMark, errorText } from '../../store';
import { closeDesignVariations, openDesignVariations } from '../../lib/actions';
import { ConversationSwitcher, LineageBar } from './ConversationSwitcher';
import { settledReplies } from '@shared/conversation-fork';
import { Tooltip } from '../../components/Tooltip';
import { ConversationsModal } from '../Conversations';
import { aiAdmitted, type ConversationMoves } from './useConversationMoves';
import type { OpenProject, ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { ChatRecipient } from './useChatRecipient';
import type { ConversationTree } from './useConversationTree';
import type { ComposerActions } from './useComposerActions';

/**
 * The conversation bar: the switcher, Design Variations and New, where a fork came from, and the conversation
 * manager.
 */
export function ChatHead(chat: {
  snap: OpenProject;
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  recipient: ChatRecipient;
  tree: ConversationTree;
  moves: ConversationMoves;
  composer: ComposerActions;
}) {
  const { snap } = chat;
  const { conversation, hasDraft, openChats, sending, clearingHistory } = chat.state;
  const { msgs } = chat.model;
  const { anyRun } = chat.run;
  const { title } = chat.recipient;
  const { conversationList, branched, chatHead, turnBlocked, comparing } = chat.tree;
  const {
    opening,
    stillOpen,
    show,
    handOff,
    managing,
    setManaging,
    copyChat,
    recoverDraft,
    askClearHistory,
    newBlocked,
    headShown,
    manageConversations,
    forkFrom
  } = chat.moves;
  const { switchBlocked } = chat.composer;

  return (
    <>
      {/* Shown with or without a provider, so earlier conversations stay reachable after one is removed. */}
      {headShown && conversation && (
        <div className="chat-head" ref={chatHead}>
          {/* The conversation and branch tree switcher (#5173): the title opens every conversation as a tree. */}
          <ConversationSwitcher
            conversation={conversation}
            openRef={openChats}
            title={title}
            opening={opening}
            list={conversationList}
            head={chatHead}
            switchBlocked={switchBlocked}
            renameBlocked={snap.readOnly ? 'this project is read-only here.' : aiAdmitted() ? 'the AI is working.' : null}
            forkBlocked={turnBlocked ?? (settledReplies(msgs).length ? null : 'You can start a branch after the first reply.')}
            newBlocked={newBlocked}
            canCopy={msgs.length > 0}
            clearBlocked={
              // Main deletes nothing in a project open read-only here: the question would say otherwise.
              snap.readOnly
                ? 'This project is open read-only here.'
                : clearingHistory
                  ? 'The conversation history is being cleared.'
                  : sending
                    ? 'Your message is still being sent.'
                    : anyRun
                      ? 'Available when the AI finishes.'
                      : null
            }
            onPick={(id) => show(afterEditsOpen(id))}
            onRecoverDraft={recoverDraft}
            onFork={() => void forkFrom({})}
            onNew={() => show(api.ai.newConversation())}
            manageBlocked={switchBlocked}
            onManage={manageConversations}
            onCopyChat={() => void copyChat()}
            onClearHistory={askClearHistory}
            onHandOff={(c, list) => handOff(c, list)}
          />
          {/* Design Variations (#5175), once the conversation's family has branches to compare: pressed while it shows. */}
          {(branched || comparing) && (
            <Tooltip
              label={comparing ? 'Back to the canvas' : 'Compare variations'}
              state={comparing ? 'Esc also closes Design Variations' : 'Side by side, or type /compare'}
            >
              <button
                className="icon-btn sm"
                aria-label="Design Variations"
                aria-pressed={comparing}
                data-design-variations-toggle
                onClick={() => (comparing ? closeDesignVariations() : void openDesignVariations())}
              >
                <Columns3 />
              </button>
            </Tooltip>
          )}
          <Tooltip
            label="New conversation"
            state={
              newBlocked ??
              (hasDraft ? 'Your draft stays in Conversations and branches.' : 'Keep the current design and start with no messages.')
            }
          >
            <button
              className="btn btn-sm btn-ghost chat-new"
              aria-label="New conversation"
              disabled={!!newBlocked}
              onClick={() => show(api.ai.newConversation())}
            >
              <Plus aria-hidden="true" /> New
            </button>
          </Tooltip>
        </div>
      )}
      {/* Where a fork came from, in one line (#5173): its parent to go back to, or its name once deleted. */}
      {conversation?.lineage && (
        <LineageBar
          conversation={conversation}
          list={conversationList}
          switchBlocked={switchBlocked}
          onPick={(id) => show(afterEditsOpen(id))}
          onHandOff={() => handOff()}
        />
      )}
      {managing && managing.opening === snap.workspaceKey && (
        <ConversationsModal
          listing={managing.listing}
          opening={managing.opening}
          opener={managing.opener}
          onClose={() => setManaging(null)}
          onOpened={(c) => {
            const title = managing.opener;
            setManaging(null);
            show(Promise.resolve(c), undefined, title);
          }}
          // Its family in Design Variations (#5433): the conversation opened for it shown first. One whose design couldn't
          // go on the canvas is shown with the notice saying why, and nothing is compared.
          onCompare={(c) => {
            setManaging(null);
            const kept = c.checkout && c.checkout.status !== 'applied' && !!c.checkout.message;
            void openThread(Promise.resolve(c), opening).then(
              (shown) => {
                if (!shown || kept || !stillOpen()) return;
                // A move asked for after this one shows instead, whatever the list read meanwhile says.
                const mark = navigationMark();
                void openDesignVariations({ current: () => navigationMark() === mark });
              },
              (e: Error) => stillOpen() && toast(errorText(e) || 'Could not open that conversation.', 'error')
            );
          }}
          // Shown behind the manager, which keeps focus: only the latest switch shows.
          onSwitched={(c) =>
            void openThread(Promise.resolve(c), opening).catch(
              (e: Error) => stillOpen() && toast(errorText(e) || 'Could not open that conversation.', 'error')
            )
          }
        />
      )}
    </>
  );
}
