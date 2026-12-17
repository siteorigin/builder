import '../panels/Chat.css';
import './StartupFinder.css';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  ChevronDown,
  CircleAlert,
  CircleStop,
  Cpu,
  Eraser,
  Info,
  KeyRound,
  MessageSquareText,
  PanelRightClose,
  Settings2,
  Sparkles,
  Square
} from 'lucide-react';
import type { ProviderId } from '@shared/api';
import type { BundledModelStatus } from '@shared/personalize';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import {
  STARTUP_CHAT_TEXT_MAX,
  type StartupChatAssistantMessage,
  type StartupChatMessage,
  type StartupChatModelChoice,
  type StartupChatProject,
  type StartupChatStopReason,
  type StartupChatToolStep,
  type StartupChatUserMessage
} from '@shared/startup-chat';
import { providerLabel } from '@shared/turn-model';
import { localServerKey } from '@shared/local';
import { api, refreshProviders, setState, useStore } from '../store';
import { useI18n } from '../lib/i18n';
import { isImeComposing } from '../lib/ime';
import { composerKeyHint } from '../lib/shortcut-keys';
import type { LocalListing } from '../lib/modelPicker';
import type { StartupChat } from '../lib/use-startup-chat';
import { startupSteps, type StartupChatEnded } from '../lib/startup-chat-view';
import {
  anotherReady,
  ON_DEVICE,
  pinnedChoice,
  sendChoice,
  startupModelText,
  startupPickerRows,
  startupReadiness,
  startupTarget,
  startupTargetPhrase,
  startupTargetText
} from '../lib/startup-model-picker';
import { Md } from '../panels/chat/Markdown';
import { Steps } from '../panels/chat/TurnParts';
import { AiSetup } from '../panels/chat/AiSetup';
import { sizeToFit } from '../panels/chat/layout';
import type { ChosenDesign } from '../lib/design-gallery-state';
import { whereLabels } from '../lib/recent-places';
import { RecommendedDesigns } from './RecommendedDesigns';
import { HelpSources } from './HelpSources';
import type { HelpHere } from '../lib/help-destinations';
import { Tooltip } from './Tooltip';
import { openDialogs, Spinner, useMenu, watchDialogs, type MenuItem } from './ui';

/** What the finder's starters fill the box with: sites of the kinds people come here to make, said the way a person would. */
const FINDER_STARTERS = [
  'A bakery with online orders and a menu page',
  'A portfolio for a wedding photographer, with a page for prices',
  'A plumber in a small town, with services and a way to ask for a quote'
] as const;

/** Why a run stopped before it answered, said under what it had written. */
const STOPPED: Record<StartupChatStopReason, string> = {
  user: 'Stopped.',
  'ai-off': 'Stopped when AI features were turned off.',
  'project-open': 'Stopped when a project opened.',
  settings: 'Stopped when the AI settings changed.'
};

export interface StartupFinderProps {
  id: string;
  chat: StartupChat;
  choice: StartupChatModelChoice | undefined;
  onChoose(choice: StartupChatModelChoice | undefined): void;
  bundled: BundledModelStatus;
  /** Welcome is under the editor's outline while a project opens: the menu goes, and nothing here is acted on. */
  covered: boolean;
  /** Changed each time the finder is opened or a message was sent from the hero: the message box takes the focus. */
  focusRequest: number;
  /** Hides the column, the conversation kept: Welcome shows a strip at the window's edge to bring it back. */
  onHide(): void;
  /** It lies over the pane (a narrow window), where Escape hides it as it would a dialog; beside the pane it stays. */
  over?: boolean;
  /** A project or a site to start from is being opened: no recommended design can be started meanwhile. */
  opening?: boolean;
  /** New project, on naming the site, for a recommended design chosen with Start with this design (#5340). */
  onStart(design: ChosenDesign): void;
  /** Where an answer's Help sources can take the person (#5815): Welcome's, with its import guide. */
  help: HelpHere;
  /** Open a recent project an answer found (#6720), as its card on Welcome opens it. */
  onOpenProject(dir: string): void;
}

/**
 * The Welcome screen's design finder (#5339): a conversation with the AI about the site the author wants to build, which
 * looks through the designs on offer and suggests some (main's startup chat, #5337). It shares the editor chat's look:
 * the messages, their steps and the composer, with a model menu of its own that never changes Settings. Until a model can
 * take a message it offers the ways to set one up, as the editor's chat does.
 */
export function StartupFinder({
  id,
  chat,
  choice,
  onChoose,
  bundled,
  covered,
  focusRequest,
  onHide,
  over = false,
  opening,
  onStart,
  help,
  onOpenProject
}: StartupFinderProps) {
  const { t } = useI18n('welcome');
  const settings = useStore((s) => s.settings);
  const providers = useStore((s) => s.providers);
  // Settings being saved: main may already send by the new ones, which the composer doesn't show yet (as Chat waits).
  const switching = useStore((s) => s.settingsSaving > 0);
  const sendOnEnter = settings?.ai.sendOnEnter ?? true;
  const { view, sending, draft, setDraft } = chat;
  const menu = useMenu();
  const box = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const following = useRef(true);
  // Where the log last put itself: a scroll event landing there is its own move, not the reader's.
  const placed = useRef<number | null>(null);
  const [checking, setChecking] = useState(false);
  // A message put back in the box while its model needs setting up: the box stays, emptied or not, until a model can
  // take it (or the finder closes).
  const [keepBox, setKeepBox] = useState(false);
  const [listing, setListing] = useState<LocalListing>({ state: 'loading' });
  const listingSeq = useRef(0);

  const ai = settings?.ai;
  const target = ai ? startupTarget(choice, ai, bundled) : null;
  const readiness = target && ai ? startupReadiness(target, providers, bundled, ai) : { kind: 'setup' as const, provider: null };
  const targetText = target ? startupTargetText(target, providers) : '';
  // Automatic routing may resolve to the hosted theme finder. Advertise only what
  // that route can do until a specific general assistant is selected.
  const finderOnly = target?.kind === 'routed' || (target?.kind === 'model' && target.provider === 'siteorigin');
  const canWrite = readiness.kind === 'ready' || readiness.kind === 'not-ready';
  const running = !!view.active;
  const freeTier = providers.find((p) => p.id === 'siteorigin');
  const another = anotherReady(providers, bundled);

  // The menu, drawn over the window, goes when the editor's outline covers Welcome, or a dialog opens over it.
  useEffect(() => {
    if (covered) menu.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [covered]);
  useEffect(
    () => watchDialogs(() => openDialogs.length > 0 && menu.close()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // Opened, or a message sent from the hero: the box takes the focus, or the setup's heading while there is no box.
  useEffect(() => {
    if (!focusRequest) return;
    const frame = requestAnimationFrame(() => (box.current ?? heading.current)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focusRequest]);

  // The log follows its end while the answer is written, unless the reader has scrolled back, and never past the start of
  // the latest question: a long answer (its suggestions, best first) is read from its top, not its last card.
  const turns = view.messages.length + (view.active ? 1 : 0) + (view.ended ? 1 : 0);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el || !following.current) return;
    const asked = el.querySelectorAll<HTMLElement>('.msg-user');
    const last = asked[asked.length - 1];
    const start = last ? last.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 12 : Infinity;
    el.scrollTop = Math.min(el.scrollHeight, Math.max(0, start));
    placed.current = el.scrollTop;
  }, [turns, view.active?.text, view.active?.tools.length, view.ended]);

  useLayoutEffect(() => sizeToFit(box.current), [draft]);

  // The local server's models are asked each time the menu opens, as the editor's chat asks them; an answer after it
  // closes, or for a server since replaced, is dropped.
  const menuOpen = menu.isOpen;
  const localSetUp = providers.some((p) => p.id === 'local' && p.configured);
  const localBase = ai?.local.baseURL;
  useEffect(() => {
    if (!menuOpen || !localSetUp) return;
    const seq = ++listingSeq.current;
    setListing({ state: 'loading' });
    void Promise.resolve()
      .then(() => api.ai.localModels())
      .then(
        (r) =>
          seq === listingSeq.current && setListing({ state: 'listed', ok: r.ok, models: r.models, server: r.server, message: r.message }),
        () => seq === listingSeq.current && setListing({ state: 'listed', ok: false, models: [] })
      );
    return () => void listingSeq.current++;
  }, [menuOpen, localSetUp, localBase]);

  const openSettings = (provider?: ProviderId) =>
    setState({ modal: provider ? { kind: 'settings', tab: 'ai', provider } : { kind: 'settings', tab: 'ai' } });
  const focusBox = () => requestAnimationFrame(() => (box.current ?? heading.current)?.focus());
  const choose = (next: StartupChatModelChoice | undefined) => {
    onChoose(next);
    focusBox();
  };
  const useFreeTier = () => choose({ provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id });
  // The local server checked again: its models listed, which says whether it answers now.
  const checkAgain = async () => {
    setChecking(true);
    try {
      await api.ai.localModels();
      await refreshProviders();
    } catch {
      // The check's own answer, shown once the statuses are read again, says what went wrong.
    } finally {
      setChecking(false);
    }
  };

  // What the open menu reads each time it is drawn, so its rows follow the local server's answer and a choice.
  const source = useRef({ providers, ai, listing, bundled, choice, sending });
  source.current = { providers, ai, listing, bundled, choice, sending };
  const menuItems = (): MenuItem[] => {
    const { providers: list, ai: now, listing: local, bundled: device, choice: mine, sending: busy } = source.current;
    if (!now) return [];
    const rows = startupPickerRows(list, now, local, device, mine);
    const unready = new Set(rows.filter((r) => r.kind === 'setup').map((r) => r.provider));
    const server = localServerKey(now.local.baseURL);
    const items: MenuItem[] = [];
    const setup: MenuItem[] = [];
    for (const row of rows) {
      if (row.kind === 'default')
        items.push({
          id: 'default',
          label: row.label,
          description: row.description,
          ariaLabel: `${row.label}: ${row.description}`,
          checked: row.checked,
          disabled: busy || undefined,
          onSelect: () => choose(undefined)
        });
      else if (row.kind === 'bundled')
        items.push({
          id: 'bundled',
          label: row.label,
          description: row.description,
          ariaLabel: `${row.label}: ${row.description}`,
          checked: row.checked,
          disabled: busy || !row.ready || undefined,
          onSelect: () => choose('bundled')
        });
      else if (row.kind === 'heading') {
        if (!unready.has(row.provider)) items.push({ id: `h-${row.provider}`, heading: row.label });
      } else if (row.kind === 'info') items.push({ id: `i-${row.provider}`, label: row.label, info: true });
      else if (row.kind === 'setup')
        setup.push({
          id: `s-${row.provider}`,
          label: row.label,
          description: row.reason,
          action: row.action,
          ariaLabel: `${row.label}, ${row.reason}: ${row.action}`,
          onSelect: () => openSettings(row.provider)
        });
      else
        items.push({
          id: `m-${row.provider}-${row.id ?? ''}`,
          label: row.label,
          description: row.description,
          ariaLabel: `${row.label}, ${providerLabel(row.provider, row.provider === 'local' ? server : null)}`,
          checked: row.checked,
          // A model the server no longer lists can't be chosen again.
          disabled: busy || row.description === 'Not listed by the server now' || undefined,
          onSelect: () => choose(row.choice)
        });
    }
    return [
      { id: 'scope', label: 'Your pick changes this chat only.', info: true },
      ...items,
      ...(setup.length ? [{ heading: 'Needs setup' }, ...setup] : []),
      { separator: true },
      { id: 'manage', label: 'Default model and providers…', icon: <Settings2 />, onSelect: () => openSettings() }
    ];
  };
  const openMenu = (el: HTMLElement, focusLast = false) => {
    if (!menu.isOpen) void refreshProviders();
    menu.openAt(el, menuItems, 'Model for this chat', { focusLast, above: true });
  };
  const menuKeys = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    openMenu(e.currentTarget, e.key === 'ArrowUp');
  };

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || !target || !canWrite || running || sending || switching || covered) return;
    setDraft('');
    following.current = true;
    void chat.send(text, sendChoice(choice, target));
  };
  /**
   * The ended exchange sent again, to where it went (the model that took it, else the one the finder named), never to
   * whatever the menu says now: a message meant for this computer stays here. With `share`, once the author has agreed
   * that model may have the conversation.
   */
  const againTo = (ended: StartupChatEnded): { model: StartupChatModelChoice | undefined; name: string } => {
    if (ended.model) return { model: pinnedChoice(ended.model) ?? undefined, name: startupModelText(ended.model) };
    const named = ended.runId ? chat.sentWith(ended.runId) : { has: false, model: undefined };
    const model = named.has ? named.model : target ? sendChoice(choice, target) : undefined;
    const where = named.has && ai ? startupTarget(model, ai, bundled) : target;
    return { model, name: where ? startupTargetPhrase(where, providers) : 'the same model' };
  };
  const resend = (ended: StartupChatEnded, share: boolean) => {
    if (!target || !ended.runId || running || sending || switching || covered) return;
    following.current = true;
    void chat.send(ended.user.text, againTo(ended).model, share ? ended.runId : undefined);
  };
  /**
   * The message put back in the box, before anything written since, to change it, send it elsewhere, or not at all: the
   * share question declined, or a message to write again (its model gone, say).
   */
  const putBack = (ended: StartupChatEnded) => {
    chat.dismiss();
    setDraft(draft.trim() ? `${ended.user.text}\n\n${draft}` : ended.user.text);
    setKeepBox(setupNeeded);
    focusBox();
  };
  const startOver = () => {
    void chat.reset();
    focusBox();
  };

  const modelButton = (
    <Tooltip label="Change this chat’s model" state={`This chat: ${targetText}`}>
      <button
        type="button"
        className="btn btn-sm btn-ghost composer-model"
        aria-label={`This chat: ${targetText}. Change this chat’s model`}
        disabled={covered}
        {...menu.triggerProps()}
        onClick={(e) => openMenu(e.currentTarget)}
        onKeyDown={menuKeys}
      >
        {/* The free tier by the name it was chosen by, as the editor's composer shows it (#6137); its model is in the tooltip. */}
        <span className="label">
          {target?.kind === 'model' && target.provider === 'siteorigin' ? providerLabel('siteorigin') : targetText}
        </span>
        <ChevronDown className="caret" aria-hidden="true" />
      </button>
    </Tooltip>
  );

  const setupNeeded = readiness.kind === 'setup';
  // A run under way keeps its box and Stop, whatever the next message's model now needs, and a message put back in the
  // box stays in sight while a model is set up for it.
  const composing = !setupNeeded || running || sending || keepBox || !!draft.trim();
  useEffect(() => {
    if (!setupNeeded) setKeepBox(false);
  }, [setupNeeded]);
  const empty = turns === 0;
  // Nothing set up yet: the editor chat's own setup (#6137), the same two ways and the same confirm step, but as the
  // pane's second choice rather than its first: beside Welcome's designs and Themes', choosing a design is the one primary
  // action, so setting up the AI that helps choose takes outlined buttons. With a model set up elsewhere, switching to it
  // leads instead.
  const connect =
    setupNeeded &&
    (another ? (
      <div className="chat-connect-start finder-connect">
        <button
          type="button"
          className="btn connected-model"
          {...menu.triggerProps()}
          onClick={(e) => openMenu(e.currentTarget)}
          onKeyDown={menuKeys}
        >
          <Cpu aria-hidden="true" /> Choose another model <ChevronDown className="caret" aria-hidden="true" />
        </button>
        <button type="button" className="btn" onClick={() => openSettings()}>
          <KeyRound aria-hidden="true" /> Connect a provider
        </button>
      </div>
    ) : (
      <div className="finder-connect">
        <AiSetup
          id={`${id}-setup`}
          // In the empty column it is the heading too; under a conversation, the buttons take the composer's place.
          title={empty ? t('finder.setupTitle') : undefined}
          detail={empty ? t('finder.setupDetail') : undefined}
          freeTier={freeTier}
          primary={false}
          onUseFree={useFreeTier}
          onOwnKey={() => openSettings()}
          disabled={covered}
        />
      </div>
    ));

  return (
    // Over the pane, Escape hides the finder once a menu or tooltip in it has had the key. Beside the pane it is part of the
    // screen, and only its Hide puts it away.
    <aside
      id={id}
      className="welcome-finder"
      aria-labelledby={`${id}-title`}
      onKeyDown={(e) => {
        if (!over || e.key !== 'Escape' || e.defaultPrevented || isImeComposing(e)) return;
        e.preventDefault();
        if (!e.repeat) onHide();
      }}
    >
      <header className="finder-head">
        <h2 id={`${id}-title`} ref={heading} tabIndex={-1}>
          <Sparkles aria-hidden="true" />
          {/* One line in the title band, cut short rather than wrapped where caption buttons or zoom narrow it. */}
          <span className="finder-title-text">{t('finder.title')}</span>
        </h2>
        {(view.messages.length > 0 || view.active || view.ended) && (
          <Tooltip label="Clear conversation" state="Starts again from an empty conversation">
            <button type="button" className="icon-btn" aria-label="Clear conversation" disabled={covered} onClick={startOver}>
              <Eraser aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        <Tooltip label="Hide the AI panel" state="The conversation is kept">
          <button
            type="button"
            className="icon-btn"
            aria-label="Hide the AI panel"
            aria-expanded="true"
            aria-controls={id}
            onClick={onHide}
          >
            <PanelRightClose aria-hidden="true" />
          </button>
        </Tooltip>
      </header>
      <div
        ref={log}
        className="chat-log finder-log"
        role="log"
        aria-label="Conversation with the AI"
        aria-busy={running || undefined}
        tabIndex={empty ? undefined : 0}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (placed.current !== null && Math.abs(el.scrollTop - placed.current) < 2) return;
          placed.current = null;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {empty && (
          // The starters sit just above the box they fill, as the editor chat's do, the heading still at the top.
          <div className={`chat-empty finder-empty${setupNeeded ? '' : ' composing'}`}>
            {/* Setting up, the setup holds the heading, so its confirm step takes the heading's place. */}
            {!(setupNeeded && !another) && (
              <div className="chat-empty-head">
                <h3>{setupNeeded ? 'Choose another model' : t('finder.emptyHeading')}</h3>
                <p>{setupNeeded ? t('finder.connectDetail') : finderOnly ? t('finder.designDetail') : t('finder.emptyDetail')}</p>
              </div>
            )}
            {/* Starters fill the box, as the editor chat's do; once something is written they step aside rather than replace it. */}
            {!setupNeeded && !draft.trim() && (
              <div className="suggestions" role="group" aria-labelledby={`${id}-starters`}>
                <p className="suggestions-label" id={`${id}-starters`}>
                  Choose one to fill the message box
                </p>
                {FINDER_STARTERS.map((text) => (
                  <button
                    key={text}
                    type="button"
                    className="suggestion"
                    disabled={covered}
                    onClick={() => {
                      setDraft(text);
                      requestAnimationFrame(() => {
                        sizeToFit(box.current);
                        box.current?.focus();
                      });
                    }}
                  >
                    <MessageSquareText aria-hidden="true" />
                    <span className="suggestion-body">
                      <span className="suggestion-text">{text}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
            {connect}
          </div>
        )}
        {pairs(view.messages).map(({ user, answer }) => (
          <Fragment key={user.runId}>
            <div className="msg-user">
              <span className="sr-only">You: </span>
              {user.text}
            </div>
            {answer && (
              <Answer
                m={answer}
                steps={view.steps[answer.runId] ?? []}
                covered={covered || !!opening}
                onStart={onStart}
                onOpenProject={onOpenProject}
                help={help}
              />
            )}
          </Fragment>
        ))}
        {view.active && (
          <>
            <div className="msg-user">
              <span className="sr-only">You: </span>
              {view.active.user.text}
            </div>
            <div className="msg-ai" aria-busy="true">
              <span className="sr-only">AI: </span>
              {view.active.tools.length > 0 && <Steps items={startupSteps(view.active.tools, t)} recent={3} />}
              {view.active.text ? (
                <div className="text">
                  <Md text={view.active.text} />
                </div>
              ) : (
                view.active.tools.length === 0 && (
                  <p className="finder-status">
                    <Spinner decorative />
                    {view.active.model ? `Asking ${startupModelText(view.active.model)}…` : 'Getting started…'}
                  </p>
                )
              )}
            </div>
          </>
        )}
        {view.ended?.runId && (
          <Ended
            ended={view.ended}
            idBase={id}
            busy={running || sending || switching || covered}
            againName={againTo(view.ended).name}
            onRetry={() => view.ended && resend(view.ended, false)}
            onShare={() => view.ended && resend(view.ended, true)}
            onPutBack={() => view.ended && putBack(view.ended)}
            onRepair={(repair) => openSettings(repair === 'key' ? repairProvider(view.ended, target) : undefined)}
          />
        )}
      </div>
      {!empty && !running && connect}
      {/* Refused before anything was sent: said by the box, which has the message back. */}
      {view.ended && !view.ended.runId && view.ended.outcome.kind === 'failed' && (
        <div className="scope-note danger finder-refused" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>
            {view.ended.outcome.error.message}{' '}
            {view.ended.outcome.error.repair && (
              <button
                type="button"
                className="link"
                onClick={() =>
                  openSettings(
                    view.ended?.outcome.kind === 'failed' && view.ended.outcome.error.repair === 'key'
                      ? repairProvider(view.ended, target)
                      : undefined
                  )
                }
              >
                Open AI settings
              </button>
            )}
          </span>
        </div>
      )}
      {readiness.kind === 'not-ready' && (
        <div className="chat-not-ready finder-not-ready" role="status">
          <div className="scope-note danger">
            <CircleAlert aria-hidden="true" />
            <span>
              <strong>
                {readiness.stage === 'chat'
                  ? `Your ${readiness.remote ? 'remote' : 'local'} model did not answer.`
                  : `Can’t use your ${readiness.remote ? 'remote' : 'local'} model server.`}
              </strong>{' '}
              {readiness.message}
            </span>
          </div>
          <div className="finder-actions">
            <button
              type="button"
              className="btn btn-sm"
              aria-busy={checking || undefined}
              disabled={checking}
              onClick={() => void checkAgain()}
            >
              {checking ? <Spinner decorative /> : null} {checking ? 'Checking…' : 'Check again'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => openSettings('local')}>
              <Settings2 aria-hidden="true" /> Open AI settings
            </button>
          </div>
        </div>
      )}
      {(readiness.kind === 'warming' || readiness.kind === 'unavailable') && (
        <p className="scope-note finder-warming" role="status">
          <Info aria-hidden="true" />
          <span>
            {readiness.kind === 'warming'
              ? `The ${ON_DEVICE.toLowerCase()} is getting ready. Choose another model to start now.`
              : `The ${ON_DEVICE.toLowerCase()} can’t run on this computer now. Choose another model.`}
          </span>
        </p>
      )}
      {readiness.kind === 'ready' && readiness.note && (
        <p className="scope-note finder-warming" role="status">
          <CircleAlert aria-hidden="true" />
          <span>{readiness.note}</span>
        </p>
      )}
      {composing && (
        <form
          className="composer finder-composer"
          onSubmit={submit}
          onClick={(e) => !(e.target instanceof Element && e.target.closest('button, textarea, select, a')) && box.current?.focus()}
        >
          <div className="composer-field">
            <textarea
              ref={box}
              rows={1}
              value={draft}
              maxLength={STARTUP_CHAT_TEXT_MAX}
              placeholder={
                finderOnly
                  ? view.messages.length
                    ? t('finder.refine')
                    : t('hero.finderPlaceholder')
                  : view.messages.length
                    ? 'Reply, or ask for something else'
                    : t('finder.placeholder')
              }
              aria-label={t('finder.composer')}
              disabled={covered}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || isImeComposing(e) || !(sendOnEnter ? !e.shiftKey : e.metaKey || e.ctrlKey)) return;
                e.preventDefault();
                if (!e.repeat) submit();
              }}
            />
          </div>
          <div className="composer-foot">
            {modelButton}
            <span className="composer-keys" aria-hidden="true">
              <span>{composerKeyHint(api.platform, sendOnEnter, 'send')}</span>
            </span>
            {running ? (
              <Tooltip label="Stop">
                <button type="button" className="send-btn finder-stop" aria-label="Stop" onClick={chat.stop}>
                  <Square fill="currentColor" aria-hidden="true" />
                </button>
              </Tooltip>
            ) : (
              <button
                type="submit"
                className="send-btn"
                aria-label="Send"
                aria-disabled={!draft.trim() || !canWrite || sending || switching || covered || undefined}
                // Held, Enter on the button is one press, as it is in the box.
                onKeyDown={(e) => e.key === 'Enter' && e.repeat && e.preventDefault()}
              >
                {sending ? <Spinner decorative /> : <ArrowUp aria-hidden="true" />}
              </button>
            )}
          </div>
        </form>
      )}
      {menu.node}
    </aside>
  );
}

/** The conversation's messages as the exchanges they are: each request with its answer. */
function pairs(messages: readonly StartupChatMessage[]) {
  const out: { user: StartupChatUserMessage; answer: StartupChatAssistantMessage | null }[] = [];
  for (const m of messages) {
    if (m.role === 'user') out.push({ user: m, answer: null });
    else if (out.length && !out[out.length - 1].answer) out[out.length - 1].answer = m;
  }
  return out;
}

/** The provider whose key a failed run asks for: the model it went to, else the one the finder would send to. */
function repairProvider(ended: StartupChatEnded | null, target: ReturnType<typeof startupTarget> | null): ProviderId | undefined {
  const source = ended?.model?.source;
  if (source && source !== 'bundled') return source;
  return target?.kind === 'model' ? target.provider : undefined;
}

/**
 * An answer: its words, the designs it recommends or the recent projects it found, and under them the model that wrote
 * it, with its steps folded.
 */
function Answer({
  m,
  steps,
  covered,
  onStart,
  help,
  onOpenProject
}: {
  m: StartupChatAssistantMessage;
  steps: StartupChatToolStep[];
  covered: boolean;
  onStart(design: ChosenDesign): void;
  help: HelpHere;
  onOpenProject(dir: string): void;
}) {
  const { t } = useI18n('welcome');
  const [open, setOpen] = useState(false);
  // Its Help sources go nowhere while Welcome is covered or a project is on its way (#5815).
  const shown = useRef(!covered);
  shown.current = !covered;
  const guard = useCallback(() => () => shown.current, []);
  return (
    <div className="msg-ai">
      <span className="sr-only">AI: </span>
      {m.text && (
        <div className="text">
          <Md text={m.text} />
        </div>
      )}
      <HelpSources sources={m.helpSources} here={help} guard={guard} />
      {m.recommendations.length > 0 && (
        <RecommendedDesigns designs={m.recommendations} brief={m.brief} disabled={covered} onStart={onStart} />
      )}
      {!!m.projects?.length && <FoundProjects projects={m.projects} disabled={covered} onOpen={onOpenProject} />}
      <div className="finder-turn-foot">
        <p className="turn-handled">
          <Cpu aria-hidden="true" />
          <span>Answered by {startupModelText(m.model)}</span>
        </p>
        {steps.length > 0 && (
          <button type="button" className="steps-earlier" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide steps' : steps.length === 1 ? 'Show 1 step' : `Show ${steps.length} steps`}
            <ChevronDown aria-hidden="true" />
          </button>
        )}
      </div>
      {open && <Steps items={startupSteps(steps, t)} />}
    </div>
  );
}

/**
 * The recent projects an answer found (#6720), each with its folder and a way to open it as its card on Welcome does,
 * or, its folder missing, that it is: Welcome's card finds it.
 */
function FoundProjects({
  projects,
  disabled,
  onOpen
}: {
  projects: readonly StartupChatProject[];
  disabled: boolean;
  onOpen(dir: string): void;
}) {
  const { t } = useI18n('welcome');
  const where = whereLabels(projects);
  return (
    <ul className="finder-projects" aria-label={t('finder.projects.label')}>
      {projects.map((p) => (
        <li key={p.dir} className="finder-project">
          <span className="finder-project-text">
            <span className="finder-project-name">{p.name}</span>
            <span className="finder-project-where">{where.get(p.dir)}</span>
          </span>
          {p.missing ? (
            <span className="finder-project-missing">{t('recents.folderNotFound')}</span>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              aria-label={t('finder.projects.open', { name: p.name })}
              disabled={disabled}
              onClick={() => onOpen(p.dir)}
            >
              {t('recents.open')}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A run that ended without an answer: what it had said, and why it ended, with the way on. */
function Ended({
  ended,
  idBase,
  busy,
  againName,
  onRetry,
  onShare,
  onPutBack,
  onRepair
}: {
  ended: StartupChatEnded;
  idBase: string;
  busy: boolean;
  /** Where sending it again goes: the model it went to, said on the button, whatever the menu says now. */
  againName: string;
  onRetry(): void;
  onShare(): void;
  onPutBack(): void;
  onRepair(repair: 'settings' | 'key'): void;
}) {
  const { t } = useI18n('welcome');
  const edit = (
    <button type="button" className="link-btn" disabled={busy} onClick={onPutBack}>
      Edit message
    </button>
  );
  const outcome = ended.outcome;
  const share = outcome.kind === 'failed' && outcome.error.code === 'share' && ended.model;
  return (
    <>
      <div className="msg-user">
        <span className="sr-only">You: </span>
        {ended.user.text}
      </div>
      <div className="msg-ai">
        <span className="sr-only">AI: </span>
        {ended.tools.length > 0 && (
          <Steps
            items={startupSteps(ended.tools, t, true)}
            stopped={outcome.kind === 'stopped'}
            failed={outcome.kind === 'failed'}
            recent={3}
          />
        )}
        {ended.text && (
          <div className="text">
            <Md text={ended.text} />
          </div>
        )}
        {outcome.kind === 'stopped' ? (
          <p className="finder-ended">
            <CircleStop aria-hidden="true" /> {STOPPED[outcome.reason]}{' '}
            <button type="button" className="link-btn" disabled={busy} onClick={onRetry}>
              Send again to {againName}
            </button>{' '}
            {edit}
          </p>
        ) : share ? (
          // Messages answered on this computer would go to a model elsewhere with this one: only once the author agrees.
          <div className="finder-question" role="group" aria-labelledby={`${idBase}-share`}>
            <p id={`${idBase}-share`}>
              <Info aria-hidden="true" /> {outcome.error.message}
            </p>
            <div className="finder-actions">
              <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={onShare}>
                Send to {ended.model?.label}
              </button>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={onPutBack}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          outcome.kind === 'failed' && (
            <div className="scope-note danger finder-failed" role="alert">
              <CircleAlert aria-hidden="true" />
              <span>
                {outcome.error.message}{' '}
                {outcome.error.repair && (
                  <button type="button" className="link" onClick={() => outcome.error.repair && onRepair(outcome.error.repair)}>
                    {outcome.error.repair === 'key' ? 'Add key' : 'Open AI settings'}
                  </button>
                )}{' '}
                <button type="button" className="link" disabled={busy} onClick={onRetry}>
                  Try again with {againName}
                </button>{' '}
                <button type="button" className="link" disabled={busy} onClick={onPutBack}>
                  Edit message
                </button>
              </span>
            </div>
          )
        )}
      </div>
    </>
  );
}
