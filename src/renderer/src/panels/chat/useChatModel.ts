import { useMemo, useSyncExternalStore } from 'react';
import { saveSettings, toast, useStore } from '../../store';
import { EDITOR_CONTEXT } from '@shared/editor-models';
import { useEditorModels } from '../../lib/editor-models';
import { localStudentName } from '@shared/ai-students';
import { chatAi, chatModelFor, defaultChatModel, deviceThinkingFor, storedPick } from '../../lib/chatModel';
import { routingFrontier } from '../../lib/chatQueue';
import { useBundledModel } from '../../lib/bundled-model';
import { useOffline } from '../../lib/connection';
import { deviceRecovery } from '../../lib/device-recovery';
import { isRemoteShell } from '../../lib/remote-session';
import type { ChatState } from './useChatState';

const watchNetwork = (changed: () => void) => {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
};
const ignoreNetwork = () => () => {};

/** The model this conversation goes to and the provider behind it, and whether either can take a message now. */
export function useChatModel(chat: { state: ChatState }) {
  const { conversation, providers, settings, aiOpen } = chat.state;

  // This conversation's own model (#3393): the one picked from its menu, else the one its turns went to, else the
  // default model from Settings. Everything below that works out where a message goes reads it, never the default.
  // This conversation's pick: one made this session, else one kept from before (read once per conversation, since the
  // store's selector must return the same object each time it is asked).
  const sessionPick = useStore((s) => (s.conversation ? s.chatModels[s.conversation.id] : undefined));
  const conversationKey = conversation?.id;
  const keptPick = useMemo(() => (conversationKey ? storedPick(conversationKey) : null), [conversationKey]);
  const picked = sessionPick ?? keptPick ?? undefined;
  const chatModel = settings ? chatModelFor(settings.ai, providers, conversation?.messages, picked) : null;
  /** This chat routes automatically (#3866): each request goes to the tier that suits it, so no one model is named. */
  const routed = !!chatModel?.routed;
  const pinned = chatModel?.onDevice;
  const ownEditor = useStore((s) => !isRemoteShell(s));
  const predictRecipient = routed && ownEditor;
  const follow = ownEditor && (routed || !!pinned || (aiOpen && !!settings?.ai.enabled));
  const [bundled] = useBundledModel(follow);
  const editorModels = useEditorModels(follow);
  const loaded = useMemo(
    () =>
      editorModels?.active
        ? {
            state: 'ready' as const,
            target: editorModels.active,
            model: localStudentName(editorModels.active),
            windowTokens: EDITOR_CONTEXT
          }
        : bundled,
    [editorModels?.active, bundled]
  );
  const offlineAvailable = !!editorModels?.platform && (editorModels.downloads || editorModels.models.some((m) => m.phase !== 'available'));
  const device = ownEditor && loaded.state === 'ready' ? loaded.target : undefined;
  const installed = !!pinned && ownEditor && editorModels?.active === pinned;
  const thinking = deviceThinkingFor(chatModel, ownEditor ? (editorModels?.active ?? null) : null, settings?.ai.editorThinking);
  const deviceThinking =
    thinking === null
      ? null
      : {
          enabled: thinking,
          choose(editorThinking: boolean) {
            void saveSettings({ ai: { editorThinking } }).catch((e: unknown) =>
              toast(e instanceof Error && e.message ? e.message : 'Could not save the Thinking preference.', 'error')
            );
          }
        };
  const noNetwork = useOffline();
  /** This chat's own offline model isn't ready (#6980): what it is waiting for, and the way to get it back. */
  const recovery =
    pinned && pinned !== device
      ? deviceRecovery(pinned, editorModels, settings?.ai.editorModel ?? null, noNetwork, settings?.ai.editorPrecision)
      : null;
  const offline = useSyncExternalStore(
    predictRecipient || installed ? watchNetwork : ignoreNetwork,
    () => (predictRecipient || installed) && navigator.onLine === false,
    () => false
  );
  /** The paid model routing could send this chat's next message to, which a queued message holds for if it changes. */
  const paidFrontier = settings ? routingFrontier(settings.ai, providers) : null;
  const defaultModel = settings ? defaultChatModel(settings.ai) : null;
  const chatSettings = useMemo(
    () => (settings && chatModel ? chatAi(settings.ai, chatModel) : undefined),
    [settings, chatModel?.provider, chatModel?.id, pinned]
  );
  const provider = pinned ? undefined : providers.find((p) => p.id === chatSettings?.provider);
  const configured = pinned ? pinned === device : !!provider?.configured;
  /**
   * A local address is available to try. Only a successful check makes it a connected alternative, and the free
   * SiteOrigin tier, offered to everyone, counts only once it has answered (#3865): until then it is offered itself.
   */
  const anyConnected =
    !!device || providers.some((p) => p.configured && (p.id === 'local' ? p.check?.ok : p.id === 'siteorigin' ? p.serviceCheck?.ok : true));
  /** Nothing connected and nothing to switch to: the chat is where AI is set up (#6137). */
  const settingUp = !configured && !recovery && !anyConnected;
  const freeTier = providers.find((p) => p.id === 'siteorigin');
  // The local server or model failed the last time anything asked it: Chat says so instead of offering starters.
  const notReady = configured && provider?.id === 'local' && provider.check && !provider.check.ok ? provider.check : null;
  const msgs = conversation?.messages ?? [];

  return {
    chatModel,
    routed,
    pinned,
    predictRecipient,
    loaded,
    device,
    installed,
    deviceThinking,
    recovery,
    offlineAvailable,
    offline,
    paidFrontier,
    defaultModel,
    chatSettings,
    provider,
    configured,
    anyConnected,
    settingUp,
    freeTier,
    notReady,
    msgs
  };
}

export type ChatModelState = ReturnType<typeof useChatModel>;
