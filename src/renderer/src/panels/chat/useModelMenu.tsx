import { useEffect, useRef } from 'react';
import { ChevronDown, Cpu, KeyRound, Settings2, Sparkles } from 'lucide-react';
import type { ProviderId } from '@shared/api';
import { api, getState, refreshProviders, saveSettings, setState, toast, useStore } from '../../store';
import { recipientText } from '../../lib/chatRecipient';
import { localStudentName, STUDIO_ONE } from '@shared/ai-students';
import { fullModelId, providerLabel, remoteServerHost, turnModelText } from '@shared/turn-model';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { localServerKey } from '@shared/local';
import { modelPickerRows, type ModelPickerRow } from '../../lib/modelPicker';
import { deviceChat, defaultPatch, ROUTED_CHAT, sameChatModel, storePick, type ChatModel } from '../../lib/chatModel';
import type { MenuItem } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRecipient } from './useChatRecipient';
import type { RunStripParts } from './runStripParts';

/** The menu that picks this conversation’s model, and the buttons that open it. */
export function useModelMenu(chat: { state: ChatState; model: ChatModelState; recipient: ChatRecipient; strip: RunStripParts }) {
  const { providers, modelMenu, setupMenu, aiSetup, sending, localListing, setLocalListing, listingSeq, focusComposer } = chat.state;
  const { recovery, configured, settingUp, freeTier, chatModel, routed, pinned, device, defaultModel, chatSettings } = chat.model;
  const { inFlight, pending, setServerModel, probeSeq, next, localBaseURL } = chat.recipient;
  const { runModelShown } = chat.strip;

  const openSettings = () => setState({ modal: { kind: 'settings', tab: 'ai' } });
  /** Settings at one provider's setup: its key, or the local server. */
  const openProviderSettings = (p: ProviderId) => setState({ modal: { kind: 'settings', tab: 'ai', provider: p } });
  /** Settings where this chat can be set up to send: at its own offline model while that is missing (#6980). */
  const openSetup = () => {
    const at = recovery?.action?.at;
    if (!at) return openSettings();
    recovering.current = getState().conversation?.id ?? null;
    setState({ modal: { kind: 'settings', tab: 'ai', editorModel: at } });
  };
  // The model came back while Settings was open, and what opened them has gone from the chat: once they close, the
  // author goes on in that conversation's message box.
  const recovering = useRef<string | null>(null);
  const inSettings = useStore((s) => s.modal?.kind === 'settings');
  useEffect(() => {
    if (inSettings || !recovering.current) return;
    const id = recovering.current;
    recovering.current = null;
    if (configured && getState().conversation?.id === id && !getState().modal) focusComposer();
    // Only as Settings close: the model becoming ready later leaves the focus where it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inSettings]);
  /**
   * This conversation's model (#3393): a pick here changes no other chat and not the default (Make default, or Settings,
   * does). It is kept with the conversation's ID, and a local one with its server.
   * `first`: for Automatic, the model the server listed first just now, which the next message goes to.
   */
  const chooseModel = (row: Extract<ModelPickerRow, { kind: 'model' }>, first?: string) => {
    const now = getState();
    if (!now.conversation || !now.settings) return;
    const pick: ChatModel = {
      provider: row.provider,
      id: row.id,
      ...(row.provider === 'local' ? { localServer: localServerKey(now.settings.ai.local.baseURL) } : {})
    };
    setState({ chatModels: { ...now.chatModels, [now.conversation.id]: pick } });
    storePick(now.conversation.id, pick);
    // The composer's own answer from the server may be older than the list just shown: the next message names this one.
    if (first && row.provider === 'local' && row.id === null) {
      probeSeq.current++;
      setServerModel({ baseURL: now.settings.ai.local.baseURL, id: first });
    }
  };
  /** Automatic routing or SiteOrigin Studio's own loaded weights for this chat alone. */
  const chooseChat = (pick: ChatModel) => {
    const now = getState();
    if (!now.conversation) return;
    setState({ chatModels: { ...now.chatModels, [now.conversation.id]: pick } });
    storePick(now.conversation.id, pick);
    focusComposer();
  };
  /**
   * The empty chat's free choice (#3865): SiteOrigin AI becomes this chat's model, like any pick from the model menu.
   * The default model, which other chats and the code editor's repairs use, is left alone: making it the default is
   * the model menu's Make default, or Settings'. Nothing is sent until a message.
   */
  const useFreeTier = () => {
    const now = getState();
    if (!now.conversation) return;
    const pick: ChatModel = { provider: 'siteorigin', id: SITEORIGIN_AI_MODEL.id };
    setState({ chatModels: { ...now.chatModels, [now.conversation.id]: pick } });
    storePick(now.conversation.id, pick);
    focusComposer();
  };
  /** Connect to send offers the setup's own two choices first (#6837), not only Settings, where a key is asked for. */
  const offersSetup = settingUp && !!freeTier;
  const setupOffered = useRef(offersSetup);
  setupOffered.current = offersSetup;
  const setupItems = (el: HTMLElement): MenuItem[] => [
    {
      label: 'Set up free SiteOrigin AI',
      icon: <Sparkles />,
      // Its confirm step, in the setup above or under the conversation, a frame later, once the menu has let go of focus:
      // for this conversation only, if it is still set up there. The draft stays, and nothing is sent.
      onSelect: () => {
        const { conversation, snapshot } = getState();
        requestAnimationFrame(() => {
          const now = getState();
          if (!setupOffered.current || now.conversation?.id !== conversation?.id) return;
          if (now.snapshot?.workspaceKey !== snapshot?.workspaceKey) return;
          aiSetup.current?.confirmFree(el);
        });
      }
    },
    { label: 'Use your own key or local model', icon: <KeyRound />, onSelect: openSettings }
  ];
  const connectToSend = (el: HTMLElement, focusLast = false) => {
    if (!offersSetup) return openSetup();
    // Read as it draws: with nothing to offer any more (a provider set up meanwhile), it closes.
    setupMenu.openAt(el, () => (setupOffered.current ? setupItems(el) : []), 'Set up AI to send', { focusLast, above: true });
  };
  /** Make this conversation's model the one new chats start with. */
  const makeDefault = async (m: ChatModel, label: string) => {
    const ai = getState().settings?.ai;
    if (!ai) return;
    try {
      await saveSettings(defaultPatch(m, ai));
      toast(`New chats now start with ${label}.`, 'info');
    } catch (e) {
      toast(`The default model could not be changed: ${e instanceof Error ? e.message : 'try again'}.`, 'error');
    }
  };
  // What the open model menu reads each time Chat renders, so its rows follow the local server's answer and a send.
  const pickerSource = useRef({ providers, ai: chatSettings, chatModel, defaultModel, localListing, sending, inFlight, device });
  pickerSource.current = { providers, ai: chatSettings, chatModel, defaultModel, localListing, sending, inFlight, device };
  const modelItems = () => {
    const {
      providers: list,
      ai,
      chatModel: mine,
      defaultModel: def,
      localListing: local,
      device: ready,
      sending: busy,
      inFlight: running
    } = pickerSource.current;
    if (!ai) return [];
    // The model the running request went to, which may differ from the next message's: a fact, not a choice.
    const thisRequest: MenuItem[] = running
      ? [{ heading: 'This request' }, { id: 'running', label: turnModelText(running), info: true }, { separator: true }]
      : [];
    const rows = modelPickerRows(list, ai, local, !!mine?.routed, mine?.onDevice ? 'selected' : ready ? 'available' : undefined);
    const isDefault = (row: Extract<ModelPickerRow, { kind: 'model' | 'routing' }>) =>
      !!def && (row.kind === 'routing' ? !!def.routed : sameChatModel({ provider: row.provider, id: row.id }, def));
    // A provider that can't take a message is one row under its own heading after the ones that can, named once, with
    // the step that sets it up in the words Settings' Providers list uses (#3393).
    const unready = new Set(rows.filter((r) => r.kind === 'setup').map((r) => r.provider));
    const setup: MenuItem[] = rows
      .filter((r): r is Extract<ModelPickerRow, { kind: 'setup' }> => r.kind === 'setup')
      .map((row) => ({
        id: `s-${row.provider}`,
        label: row.label,
        description: row.reason,
        action: row.action,
        ariaLabel: `${row.label}, ${row.reason}: ${row.action}`,
        onSelect: () => openProviderSettings(row.provider)
      }));
    const items: MenuItem[] = rows
      .filter((r) => r.kind !== 'setup' && !(r.kind === 'heading' && unready.has(r.provider)))
      .map((row): MenuItem => {
        // Automatic (#3866): this chat's requests each go to the tier that suits them.
        if (row.kind === 'routing')
          return {
            id: 'routing',
            label: row.label,
            description: row.description,
            ariaLabel: `${row.label}: ${row.description}${isDefault(row) ? ', the default for new chats' : ''}`,
            badge: isDefault(row) ? 'Default' : undefined,
            checked: row.checked,
            disabled: busy || undefined,
            onSelect: () => chooseChat({ ...ROUTED_CHAT })
          };
        if (row.kind === 'heading') return { id: `h-${row.provider}`, heading: row.label };
        if (row.kind === 'info') return { id: `i-${row.provider}`, label: row.label, info: true };
        if (row.kind === 'setup') return { id: `s-${row.provider}`, label: row.label };
        return {
          id: `m-${row.provider}-${row.id ?? ''}`,
          label: row.label,
          description: row.description,
          ariaLabel: `${row.label}, ${providerLabel(row.provider, row.provider === 'local' ? localServerKey(ai.local.baseURL) : null)}${isDefault(row) ? ', the default for new chats' : ''}`,
          // The model new chats start with is named, so this chat's own model is told apart from it.
          badge: isDefault(row) ? 'Default' : undefined,
          checked: row.checked,
          // The message being sent names the model it was written for; a choice waits until it has gone. A model the
          // server no longer lists stays shown while it is this chat's, but can't be chosen again.
          disabled: busy || row.description === 'Not listed by the server now' || undefined,
          onSelect: () => {
            void chooseModel(row, local.state === 'listed' ? local.models[0] : undefined);
            focusComposer();
          }
        };
      });
    // A direct pick belongs only to this conversation. Never save the weights as a server model or escalate a turn.
    if (ready) {
      const label = localStudentName(ready);
      items.splice(rows[0]?.kind === 'routing' ? 1 : 0, 0, {
        id: 'device',
        label: STUDIO_ONE,
        description: 'On this computer only',
        ariaLabel: `${label} on this computer only`,
        checked: mine?.onDevice === ready,
        disabled: busy || undefined,
        onSelect: () => chooseChat(deviceChat(ready))
      });
    }
    // A pick here is this chat's alone: the menu says so, and offers to make this chat's model the default.
    const chosen = rows.find(
      (r): r is Extract<ModelPickerRow, { kind: 'model' | 'routing' }> => (r.kind === 'model' || r.kind === 'routing') && r.checked
    );
    // A model the server no longer lists can stay this chat's, but is not made anyone else's.
    const promote: MenuItem[] =
      mine && chosen && !isDefault(chosen) && chosen.description !== 'Not listed by the server now'
        ? [
            {
              id: 'make-default',
              label: chosen.kind === 'routing' ? 'Make Automatic the default' : `Make ${chosen.label} the default`,
              description: 'New chats start with it',
              disabled: busy || undefined,
              onSelect: () => void makeDefault(mine, chosen.kind === 'routing' ? 'Automatic routing' : chosen.label)
            }
          ]
        : [];
    // What a pick changes is said before the choices: this chat alone.
    const scope: MenuItem = { id: 'scope', label: 'Your pick changes this chat only.', info: true };
    return [
      ...thisRequest,
      scope,
      ...items,
      ...(setup.length ? [{ heading: 'Needs setup' }, ...setup] : []),
      { separator: true },
      ...promote,
      { id: 'manage', label: 'Default model and providers…', icon: <Settings2 />, onSelect: openSettings }
    ];
  };
  /** The local server's models, asked each time the menu opens; only the newest answer is kept. */
  const listLocalModels = () => {
    const seq = ++listingSeq.current;
    setLocalListing({ state: 'loading' });
    void api.ai.localModels().then(
      (r) =>
        seq === listingSeq.current &&
        setLocalListing({ state: 'listed', ok: r.ok, models: r.models, server: r.server, message: r.message }),
      () => seq === listingSeq.current && setLocalListing({ state: 'listed', ok: false, models: [] })
    );
  };
  // The local server's models are asked while the menu is up: when it opens, when Local model becomes set up (the
  // statuses asked as it opened can say so), and when the saved server changes. An answer after it closes is dropped.
  const modelMenuOpen = modelMenu.isOpen;
  const localSetUp = providers.some((p) => p.id === 'local' && p.configured);
  useEffect(() => {
    if (!modelMenuOpen || !localSetUp) return;
    listLocalModels();
    return () => void listingSeq.current++;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelMenuOpen, localSetUp, localBaseURL]);
  const openModelMenu = (el: HTMLElement, focusLast = false) => {
    // A key saved or a server set up since the panel last asked shows in the menu once the statuses answer.
    if (!modelMenu.isOpen) void refreshProviders();
    modelMenu.openAt(el, modelItems, 'Model for this chat', { focusLast, above: true });
  };
  // The model for the next message, which may differ from the one a running turn went to. The model is the part that
  // changes between requests, so it gets the room; the provider is in its name and title. It opens the model menu in
  // place: the composer chooses the model, and Settings only sets the providers up (#954).
  // Before a provider is connected, or after this conversation's was removed: another provider already set up is offered
  // by what it is, a connected model, not by the name of the model that cannot be reached.
  const connectedModelButton = (primary: boolean, small = false) => (
    <button
      type="button"
      className={`btn${small ? ' btn-sm' : ''}${primary ? ' btn-primary' : ' btn-ghost'} connected-model`}
      {...modelMenu.triggerProps()}
      onClick={(e) => openModelMenu(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        openModelMenu(e.currentTarget, e.key === 'ArrowUp');
      }}
    >
      <Cpu aria-hidden="true" />
      Choose another model
      <ChevronDown className="caret" aria-hidden="true" />
    </button>
  );
  // A routed chat (#3866) is named Automatic: routing chooses each request's model, which its turn then says.
  // The menu and button use the short name. The tooltip and accessible name identify the loaded size.
  const buttonLabel = () => {
    if (routed) return 'Automatic';
    if (pinned) return STUDIO_ONE;
    if (!next) return '';
    if (!next.id) return providerLabel(next.provider, next.localServer);
    return `${remoteServerHost(next.localServer) ? 'Remote: ' : ''}${next.label}`;
  };
  const modelButton = next ? (
    <Tooltip
      label="Change this chat’s model"
      state={
        routed
          ? 'This chat: Automatic. Each request goes to the model that suits it.'
          : `This chat: ${pinned ? recipientText(next) : recipientText({ ...next, label: fullModelId(next) ?? next.label })}`
      }
    >
      <button
        type="button"
        className="btn btn-sm btn-ghost composer-model"
        aria-label={`${pending && runModelShown ? 'Next: ' : 'This chat: '}${routed ? 'Automatic' : pinned ? recipientText(next) : next.id ? `${next.label}, ${providerLabel(next.provider, next.localServer)}` : providerLabel(next.provider, next.localServer)}. Change this chat’s model`}
        {...modelMenu.triggerProps()}
        onClick={(e) => openModelMenu(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          openModelMenu(e.currentTarget, e.key === 'ArrowUp');
        }}
      >
        <span className="label">
          {/* Shown while the run strip names the running turn's model, so the two are told apart. */}
          {pending && runModelShown ? 'Next: ' : ''}
          {buttonLabel()}
        </span>
        <ChevronDown className="caret" aria-hidden="true" />
      </button>
    </Tooltip>
  ) : null;

  return { openSettings, openSetup, openProviderSettings, useFreeTier, offersSetup, connectToSend, connectedModelButton, modelButton };
}

export type ModelMenu = ReturnType<typeof useModelMenu>;
