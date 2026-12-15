/**
 * The startup chat (#5337): a conversation on the Welcome screen, with no project open, that helps an author choose a
 * design to start a new site from (#5334), or tells them how to do something in Studio (#5814). Main runs it
 * (src/main/startup-chat.ts) with the startup design tools (src/agent/startup-design-tools.ts) and the Studio Help ones
 * (src/agent/help-tools.ts), and tells the editor what happens as `ai:startupChat` events. This is what the editor and
 * main say to each other about it.
 *
 * The conversation lives in main's memory for as long as the app runs: never written to disk, never part of a project.
 */
import type { AiTier } from './ai-routing';
import type { ProviderId } from './api';
import type { HelpSource } from './help-docs/ref';
import { SITEORIGIN_AI_MODEL } from './siteorigin-ai';
import type { StartupBrief } from './startup-brief';
import { readRecipient, type Recipient } from './turn-model';

/**
 * Whether a design can be started from now:
 * - `installed`: its theme is installed, so a site is made from it at once, with no connection;
 * - `download`: its theme is downloaded from the theme catalogue first, which can be done now;
 * - `saved-only`: a copy of the catalogue saved earlier lists it, but the catalogue can't be reached now, so it can be
 *   looked at and chosen, and its theme downloads once the catalogue is reached again.
 */
export type DesignAvailability = 'installed' | 'download' | 'saved-only';

/**
 * A design the startup assistant recommends, checked against the designs on offer when it was chosen (DesignInventory
 * in src/catalogue/design-inventory.ts): a kit of a theme on offer, in the kit's own style or another of the theme's
 * (`variation`), with why it fits and a name for the site when the author gave one. `version` and `digest` name the
 * release it was checked against, and `availability` whether it is installed, downloaded first, or can only be
 * downloaded once the catalogue is reached again.
 */
export interface RecommendedDesign {
  themeId: string;
  themeName: string;
  kitId: string;
  kitName: string;
  /** One of the theme's style variations; absent, the kit's own style. */
  variation?: string;
  variationName?: string;
  availability: DesignAvailability;
  version: string;
  digest?: string;
  downloadSize?: number;
  rationale: string;
  suggestedSiteName?: string;
}

/** The longest message an author may send, in characters. */
export const STARTUP_CHAT_TEXT_MAX = 4000;

/**
 * The model a startup chat message goes to, chosen for the startup chat alone: Settings, and the editor's own chat,
 * are never changed by it. `bundled`: the model bundled with the app (#128), refused while it isn't ready. `automatic`:
 * the tier automatic routing gives a question (#3866). A Recipient (never a routed one): that provider and model, and
 * a local one only on the server it names. Left out: the bundled model while it is ready, else the model Settings give
 * the assistant.
 */
export type StartupChatModelChoice = 'bundled' | 'automatic' | Recipient;

export interface StartupChatSendRequest {
  text: string;
  model?: StartupChatModelChoice;
  /**
   * The run that failed with `share`, whose model the author was then told this conversation's messages answered on this
   * computer would go to, and agreed. It covers the conversation as it was, for that model, and holds only while that is
   * still the model and the conversation hasn't changed since; otherwise the send fails with `share` again.
   */
  shareHistory?: string;
}

/** The model that answered (or is answering) a run, as the chat names it. */
export interface StartupChatModel {
  /** `bundled`: the model bundled with the app; otherwise the provider set up in Settings. */
  source: 'bundled' | ProviderId;
  /** The model ID the requests are sent with. */
  id: string;
  label: string;
  /** Local only: the server, as `localServerKey` gives it. */
  localServer?: string;
  /** Local only: Settings named no model, so the server's first model took the request. */
  auto?: true;
  /** Automatic routing chose it, as this tier. */
  tier?: AiTier;
  /** It can see the pictures a tool gives beside its result (#3273). */
  vision: boolean;
  /**
   * What is sent to it leaves this computer: a hosted model, or a local server on another machine. Each run sends the
   * answered exchanges again, so a message answered on this computer would go to a model elsewhere with the next one:
   * that run fails with `share` unless the author agreed to it (`shareHistory`), as the editor's composer tells them.
   */
  leavesComputer: boolean;
}

/**
 * Why a startup chat request was refused or a run ended without an answer:
 * - `ai-off`: AI features are off in Settings;
 * - `busy`: a run is under way: stop it first;
 * - `project-open`: a project is open, and the startup chat is for the Welcome screen;
 * - `invalid`: the request itself can't be sent (an empty or overlong message, a model it can't name);
 * - `unavailable`: no model can take it (none set up, the bundled model not ready, or it stopped meanwhile);
 * - `model`: the model or its provider failed or refused;
 * - `limit`: the model used every step a run may take without answering;
 * - `stopped`: it was stopped before it started, or its provider stopped it;
 * - `share`: the model it would go to (its `model` event) is elsewhere, and the conversation holds messages answered on
 *   this computer that the author hasn't agreed may go to it: nothing was sent, and once the author agrees the same
 *   message goes again with this run's ID as `shareHistory` (or to a model here).
 */
export type StartupChatErrorCode = 'ai-off' | 'busy' | 'project-open' | 'invalid' | 'unavailable' | 'model' | 'limit' | 'stopped' | 'share';

export interface StartupChatError {
  code: StartupChatErrorCode;
  message: string;
  /** Where the author fixes it: AI settings, or the provider's API key. */
  repair?: 'settings' | 'key';
}

/** A send's answer: the run it started (its events follow), or why none did. */
export type StartupChatSendResult = { ok: true; runId: string } | { ok: false; error: StartupChatError };

export interface StartupChatUserMessage {
  role: 'user';
  runId: string;
  text: string;
}

export interface StartupChatAssistantMessage {
  role: 'assistant';
  runId: string;
  text: string;
  model: StartupChatModel;
  /**
   * The designs recommended in this answer, best first: the last recommendation recommend_designs accepted in the run,
   * each checked against the designs on offer when it was made. Empty when the answer recommends none.
   */
  recommendations: RecommendedDesign[];
  /**
   * What the author said about the site, as the recommendation that gave these designs summed it up (#5341): a project
   * made from one of them keeps it. Absent when the answer recommends none, or its recommendation gave no brief.
   */
  brief?: StartupBrief;
  /**
   * The Studio Help sections read for this answer (#5814), as the editor's chat cites them: each one a section main read
   * in this run, never anything the model wrote. Absent when it read none.
   */
  helpSources?: HelpSource[];
  /**
   * The projects on Welcome's recent list that the answer's last lookup by name or description found (#6720), best
   * match first, for the author to open: each one main read from the list, never a folder the model named. Absent when
   * the answer looked none up.
   */
  projects?: StartupChatProject[];
}

/** A project on Welcome's recent list, as an answer offers it (#6720). */
export interface StartupChatProject {
  dir: string;
  name: string;
  /** Its folder isn't there now: it can't be opened until it is found again (Welcome's Find folder…). */
  missing?: true;
}

export type StartupChatMessage = StartupChatUserMessage | StartupChatAssistantMessage;

/** One tool call of a run, as it goes. */
export interface StartupChatToolStep {
  callId: string;
  name: string;
  status: 'running' | 'done' | 'failed';
}

/**
 * Why a run stopped before it answered: the author stopped it, AI features were turned off, a project opened, or
 * Settings withdrew the local server it may have been sent to.
 */
export type StartupChatStopReason = 'user' | 'ai-off' | 'project-open' | 'settings';

/** The run under way: its message, its model once chosen, and what it has done so far. */
export interface StartupChatActiveRun {
  runId: string;
  user: StartupChatUserMessage;
  model: StartupChatModel | null;
  /** The answer's text so far. */
  text: string;
  tools: StartupChatToolStep[];
}

/**
 * The conversation as it is now. `sequence` is the last event's: an event at or below it is already in the snapshot.
 * `messages` are the answered exchanges, a user message and its answer each; a run that stopped or failed leaves none.
 */
export interface StartupChatState {
  sequence: number;
  messages: StartupChatMessage[];
  active: StartupChatActiveRun | null;
}

/**
 * What happens in the startup chat, as main tells the editor. Every event but `state` belongs to one run and carries a
 * `sequence` that grows by one with each event: an editor that reads the state (`startupChatState`) applies only the
 * events after its `sequence`. A run's events end with exactly one of `answer`, `failed` or `stopped`; none comes after
 * a reset, which sends the empty conversation as `state`: a snapshot that replaces the editor's, with a `sequence` after
 * every event before it.
 */
export type StartupChatEvent =
  | { type: 'state'; state: StartupChatState }
  | ({ sequence: number; runId: string } & (
      | { type: 'started'; user: StartupChatUserMessage }
      | { type: 'model'; model: StartupChatModel }
      | { type: 'text'; delta: string }
      | { type: 'tool'; step: StartupChatToolStep }
      | {
          type: 'answer';
          message: StartupChatAssistantMessage;
          /** Cards survived the request limit, but there was no finished answer. */
          incomplete?: true;
          /**
           * The project the author asked this answer to open (#6720), which Welcome opens as its card does: the one
           * project the lookup found, its folder there. Only on the event, never in the conversation, so it is acted on
           * once, as the answer arrives, and never again when the conversation is read back.
           */
          open?: StartupChatProject;
        }
      | { type: 'failed'; error: StartupChatError }
      | { type: 'stopped'; reason: StartupChatStopReason }
    ));

/** The fields a model choice that names a provider may have: anything else is a choice it can't be sure of. */
const CHOICE_FIELDS = new Set(['provider', 'model', 'localServer', 'auto']);

/**
 * A send request's model choice from the editor, or null when it isn't exactly one it can be: `bundled`, `automatic`
 * (never a routed recipient, which names a provider it may not go to), the SiteOrigin AI model, a named cloud model, or
 * a local model (or the server's own, `auto`) on the server it names.
 */
export function readStartupModelChoice(raw: unknown): StartupChatModelChoice | null {
  if (raw === 'bundled' || raw === 'automatic') return raw;
  if (!raw || typeof raw !== 'object' || Object.keys(raw).some((k) => !CHOICE_FIELDS.has(k))) return null;
  const r = readRecipient(raw);
  if (!r || r.routed) return null;
  if (r.provider === 'siteorigin') return r.model === SITEORIGIN_AI_MODEL.id ? r : null;
  // A cloud model is named: only a local server may pick its own.
  if (r.provider !== 'local' && !r.model) return null;
  return r;
}
