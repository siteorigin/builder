import type { ProviderId, ProviderStatus } from '@shared/api';
import type { ElementRef, ProjectState } from '@shared/types';
import { getTree } from '@engine/tree';
import { localContextWindow, type LocalToolMode } from '@shared/local';
import { localModelProfile, localWindow, type PromptProfile } from '@shared/local-models';
import { isFrontierProvider, modelProfile, type ToolSelection } from '@shared/ai-routing';
import { compactLocalProfile, preferredTiers, type RouteFacts } from '@shared/chat-route';
import { STUDENT_PROFILE } from '@shared/ai-students';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import type { BundledModelStatus } from '@shared/personalize';
import { nextRecipient, recipientText } from './chatRecipient';
import { COMPACT_PAGE_TOOL_WINDOW_TOKENS, COMPACT_SITE_TOOL_WINDOW_TOKENS, estimateTokens, FOCUSED_WINDOW_TOKENS } from '@shared/tokens';
import { replayedWords } from '@shared/earlier-summary';

/**
 * Whether a message, such as a page's copy pasted whole, may be too long for a local model's context, said in the
 * composer before it is sent. The assistant's instructions, its tools and the editor context come first in every
 * request, and building a page from pasted copy repeats the copy in its tool call, so a draft gets at most half the
 * window. Only an estimate: the main process measures the real request, and refuses one that cannot fit.
 */

/**
 * The instructions, tools and editor context before messages, measured on the business starter and rounded
 * up. A page's closed section schemas alone can take over half of a small window. Use the same threshold
 * as the agent for the compact schema. See chat-headroom.test.ts for the bounds on each reserve.
 */
export const LOCAL_OVERHEAD_TOKENS = { constrained: 4608, focused: 15_872, site: 14_336, compactPage: 9728, compactSite: 8192 } as const;
/** Minimal instructions with the general native menus. Compact and progressive menus have their own reserves below. */
// A wide site request with collection layouts and the theme lists measured 37,212 tokens.
export const MINIMAL_OVERHEAD_TOKENS = { page: 4608, site: 4352, widePage: 9216, wideSite: 37_376 } as const;
/** A general narrow edit, including all the style properties. Measured on the first Home section. */
export const NARROW_OVERHEAD_TOKENS = 4741;
/** Core style properties on Home's first section, rounded up from 3142 tokens on the Wide screen size. */
export const SMALL_OVERHEAD_TOKENS = 3156;
/** Page and site tools in a native window below FOCUSED_WINDOW_TOKENS. */
function smallPageOverhead(windowTokens: number, pageOnly: boolean, site: boolean, prompt: PromptProfile): number {
  if (prompt === 'minimal' && (pageOnly || site)) return site ? MINIMAL_OVERHEAD_TOKENS.site : MINIMAL_OVERHEAD_TOKENS.page;
  if (site) return windowTokens <= COMPACT_SITE_TOOL_WINDOW_TOKENS ? LOCAL_OVERHEAD_TOKENS.compactSite : LOCAL_OVERHEAD_TOKENS.site;
  return pageOnly && windowTokens <= COMPACT_PAGE_TOOL_WINDOW_TOKENS ? LOCAL_OVERHEAD_TOKENS.compactPage : LOCAL_OVERHEAD_TOKENS.focused;
}
/** What a request without the page tools is charged: a small model's covered selection less than the others. */
function narrowOverhead(windowTokens: number, toolMode: LocalToolMode, selection: boolean): number {
  const small = toolMode !== 'native' || windowTokens < FOCUSED_WINDOW_TOKENS;
  return selection && small ? SMALL_OVERHEAD_TOKENS : NARROW_OVERHEAD_TOKENS;
}
/** The smallest reply worth asking for, as the assistant keeps it free (budget.ts MIN_OUTPUT_TOKENS). */
const REPLY_TOKENS = 1024;

export interface HeadroomInput {
  /** The message being written. */
  draft: string;
  /** What a request replays of the conversation before it (see `replayedWords`). */
  history: readonly string[];
  /**
   * The request carries more than the small tools: it may build pages (This page or Whole site), or it is about layers
   * selected together, which take the general operations.
   */
  pageTools: boolean;
  /** The request may change only the open page (This page): a small native window gives it the compact page tool. */
  pageOnly?: boolean;
  /** Without the page tools, it is about one selected element the small selection tools cover (smallToolsCover). */
  selection?: boolean;
  /** The request may change the whole site. */
  site?: boolean;
  /** The context size set in Settings, or null to read it from the server. */
  contextWindow: number | null;
  /** The model the message would go to, or '' while that is not known. */
  model: string;
  /** The context size the server reports for that model, or null when it reports none or has not answered. */
  reportedWindow: number | null;
  toolMode: LocalToolMode;
}

export interface HeadroomWarning {
  /** What tips it over: the message itself, the conversation it joins, or a window too small for any message. */
  kind: 'draft' | 'history' | 'setup';
  draftTokens: number;
  historyTokens: number;
  /** The tokens the messages may take in all. */
  roomTokens: number;
  windowTokens: number;
  /** Neither Settings nor the server gives a size, so the model's profile is assumed. */
  assumed: boolean;
  text: string;
}

/**
 * The share of the window the messages may take: half, or less where the instructions and tools leave less. A request
 * about a selection, a component or a question carries far smaller tools than one that may build pages.
 */
export function messageRoom(
  windowTokens: number,
  toolMode: LocalToolMode,
  pageTools = true,
  pageOnly = false,
  selection = false,
  site = false,
  prompt: PromptProfile = 'full',
  toolSelection: ToolSelection = 'all'
): number {
  const half = Math.floor(windowTokens / 2);
  // The full whole-site tool set can take almost the entire window at the wide-window cutoff.
  const overhead = requestOverhead(
    windowTokens,
    toolMode === 'native' ? 'native' : 'constrained-json',
    pageTools,
    pageOnly,
    site,
    selection,
    prompt,
    toolSelection
  );
  return Math.max(0, Math.min(half, windowTokens - overhead - REPLY_TOKENS));
}

/**
 * Whether the small selection tools cover a selected element, so its request carries them rather than the general
 * tools: as the assistant decides it (selectionTools in src/agent/selection.ts, which tests keep this in step with). A
 * placed component with properties, or a text, image, button, icon or divider; not a layout element, whose content lives in
 * its children, a part nested deeper than one placement, or a component's own design.
 */
export function smallToolsCover(state: ProjectState, ref: ElementRef): boolean {
  if (ref.instancePath.length > 1 || ref.owner.kind === 'component') return false;
  let node;
  try {
    const tree = getTree(state, ref.owner);
    const id = ref.instancePath[0] ?? ref.nodeId;
    node = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
  } catch {
    return false;
  }
  if (node?.kind === 'instance') return Object.keys(state.components[node.definitionId]?.properties ?? {}).length > 0;
  return !!node && ['text', 'image', 'link', 'icon', 'divider'].includes(node.kind);
}

export { replayedWords };

const n = (t: number) => t.toLocaleString('en-US');

/** Null while the message fits; otherwise what to do about it, for a local model. */
export function headroomWarning(input: HeadroomInput): HeadroomWarning | null {
  if (!input.draft.trim()) return null;
  const set = localContextWindow(input.contextWindow);
  const profile = localModelProfile(input.model);
  // The window the run will plan against, and the tools it will get.
  const { tokens: windowTokens, known } = localWindow(set, input.reportedWindow, profile);
  const assumed = !known;
  const roomTokens = messageRoom(
    windowTokens,
    input.toolMode === 'auto' ? profile.toolCalling : input.toolMode,
    input.pageTools,
    input.pageOnly,
    !!input.selection,
    !!input.site,
    profile.prompt,
    profile.toolSelection
  );
  const draftTokens = estimateTokens(input.draft);
  const historyTokens = input.history.reduce((sum, m) => sum + estimateTokens(m), 0);
  if (draftTokens + historyTokens <= roomTokens) return null;
  const context = `the local model's ${assumed ? 'assumed ' : ''}${n(windowTokens)}-token context`;
  // A size read from the server needs nothing in Settings; one set there, or an assumed one, does.
  const inSettings = set !== null ? ' and match that size in AI settings' : assumed ? ' and set that size in AI settings' : '';
  const held = set !== null && input.reportedWindow !== null && set < input.reportedWindow;
  const larger = held ? 'raise the context size in AI settings' : `load the model with a larger context${inSettings}`;
  // Less room than a short paragraph: no message fits, however it is split.
  const kind = roomTokens < 256 ? 'setup' : draftTokens > roomTokens ? 'draft' : 'history';
  const text =
    kind === 'setup'
      ? `The assistant's instructions fill most of ${context}, so a request may not fit. To use it, ${larger}.`
      : kind === 'draft'
        ? // No count of the message itself: the note is announced, and would be again at every key typed.
          `This message is longer than ${context} leaves room for (about ${n(roomTokens)} tokens). Send the copy a few sections at a time, or ${larger}.`
        : // The assistant makes room by summarising more of the earlier messages; the author may want them kept in full.
          `With this conversation's earlier messages, this message may not fit ${context}, so the assistant will shorten more of them to a summary. To keep them in full, send the copy a few sections at a time or start a new conversation.`;
  return { kind, draftTokens, historyTokens, roomTokens, windowTokens, assumed, text };
}

/** Measured 36,871 for Home and 94,345 for the whole site. Leave at least 256 for a draft at 96K.
 * Full-schema, wide-window local models. The frontier profiles below start with fewer tools even
 * when they have a large window. Re-measure on the business starter in chat-headroom.test.ts. */
export const FULL_OVERHEAD_TOKENS = 37_120;
export const SITE_OVERHEAD_TOKENS = 94_720;
const PROGRESSIVE_OVERHEAD = { selection: 3584, page: 9728, site: 11_264 } as const;
const HOSTED_OVERHEAD = { selection: 2048, page: 4608, site: 5120 } as const;
// Measured with the flat selection forms and the initial page menu on the business starter.
// A selection with the full native instructions measured 1,048 tokens. Keep the shorter student reserve separate.
const COMPACT_OVERHEAD = { selection: 1024, instructedSelection: 1152, page: 2048, instructedPage: 3072, detailedPage: 9472 } as const;

/** About what a request takes before its messages, by the tools it gets: as messageRoom charges them, the full set too. */
export function requestOverhead(
  windowTokens: number,
  toolMode: 'native' | 'constrained-json',
  pageTools = true,
  pageOnly = false,
  site = false,
  selection = false,
  prompt: PromptProfile = 'full',
  toolSelection: ToolSelection = 'all'
): number {
  if (toolSelection === 'progressive' && toolMode === 'native' && windowTokens >= FOCUSED_WINDOW_TOKENS) {
    const reserve = prompt === 'minimal' ? HOSTED_OVERHEAD : PROGRESSIVE_OVERHEAD;
    if (!pageTools) return selection ? reserve.selection : NARROW_OVERHEAD_TOKENS;
    return site ? reserve.site : reserve.page;
  }
  if (toolSelection === 'compact') {
    if (!pageTools) {
      if (!selection) return NARROW_OVERHEAD_TOKENS;
      return prompt === 'full' && toolMode === 'native' ? COMPACT_OVERHEAD.instructedSelection : COMPACT_OVERHEAD.selection;
    }
    if (pageOnly || site) {
      if (prompt === 'minimal' || toolMode === 'constrained-json') return COMPACT_OVERHEAD.page;
      const limit = site ? COMPACT_SITE_TOOL_WINDOW_TOKENS : COMPACT_PAGE_TOOL_WINDOW_TOKENS;
      return windowTokens <= limit ? COMPACT_OVERHEAD.instructedPage : COMPACT_OVERHEAD.detailedPage;
    }
    return toolMode === 'native' ? LOCAL_OVERHEAD_TOKENS.focused : LOCAL_OVERHEAD_TOKENS.constrained;
  }
  if (!pageTools) return narrowOverhead(windowTokens, toolMode, selection);
  if (toolMode !== 'native') return LOCAL_OVERHEAD_TOKENS.constrained;
  if (windowTokens >= FOCUSED_WINDOW_TOKENS) {
    // A fine-tuned model's page and site requests take the compact page tool and short descriptions (#5494).
    if (prompt === 'minimal' && site) return MINIMAL_OVERHEAD_TOKENS.wideSite;
    if (prompt === 'minimal' && pageOnly) return MINIMAL_OVERHEAD_TOKENS.widePage;
    return site ? SITE_OVERHEAD_TOKENS : FULL_OVERHEAD_TOKENS;
  }
  return smallPageOverhead(windowTokens, pageOnly, site, prompt);
}

/** The context window the composer's ring measures against (#4543), and the tools the next request would get. */
export interface MeterWindow {
  tokens: number;
  /** No size is known for the model: its profile's, or a hosted custom model's usual one, is assumed. */
  assumed: boolean;
  toolMode: 'native' | 'constrained-json';
  /** The system message and tools the model is asked with: `minimal` for one fine-tuned for SiteOrigin Studio (#3862, #5494). */
  prompt: PromptProfile;
  toolSelection?: ToolSelection;
}

/** A hosted model the app does not list is taken to have this window, as the assistant takes it (agent/models.ts). */
export const UNLISTED_MODEL_WINDOW = 128_000;

/**
 * The window of a chosen model: a listed hosted model's own, and for a local server the smaller of the size set in
 * Settings and the one its server reports, or its profile's.
 */
export function meterWindow(
  next: { provider: ProviderId; id: string | null } | null,
  provider: Pick<ProviderStatus, 'models'> | undefined,
  local: { contextWindow: number | null; toolMode: LocalToolMode },
  reportedWindow: number | null
): MeterWindow | null {
  if (!next) return null;
  if (next.provider === 'local') {
    const profile = localModelProfile(next.id ?? '');
    const { tokens, known } = localWindow(localContextWindow(local.contextWindow), reportedWindow, profile);
    return {
      tokens,
      assumed: !known,
      toolMode: local.toolMode === 'auto' ? profile.toolCalling : local.toolMode,
      prompt: profile.prompt,
      ...(profile.toolSelection ? { toolSelection: profile.toolSelection } : {})
    };
  }
  return hostedWindow(next, provider);
}

function hostedWindow(next: { provider: ProviderId; id: string | null }, provider?: Pick<ProviderStatus, 'models'>): MeterWindow {
  const profile = modelProfile(next.provider);
  const listed = provider?.models.find((m) => m.id === next.id) ?? (next.id === null ? provider?.models[0] : undefined);
  const tokens = listed?.contextWindow;
  return typeof tokens === 'number' && tokens > 0
    ? { tokens, assumed: next.id === null, toolMode: 'native', ...profile }
    : { tokens: UNLISTED_MODEL_WINDOW, assumed: true, toolMode: 'native', ...profile };
}

/** The real allocation of the loaded weights, independent of any compatible server. */
export function deviceMeter(loaded: BundledModelStatus): (MeterWindow & { model: string }) | null {
  if (loaded.state !== 'ready' || !loaded.windowTokens) return null;
  return {
    model: `${loaded.model ?? 'the local model'} on this computer`,
    tokens: loaded.windowTokens,
    assumed: false,
    toolMode: STUDENT_PROFILE.toolCalling,
    prompt: STUDENT_PROFILE.prompt,
    toolSelection: STUDENT_PROFILE.toolSelection
  };
}

/** Estimate the first automatic attempt. Main resolves availability again when a message is actually sent. */
export function automaticMeter(
  facts: RouteFacts,
  loaded: BundledModelStatus,
  frontier: Pick<ProviderStatus, 'id' | 'models' | 'configured'> | undefined,
  models: Partial<Record<ProviderId, string>>,
  offline: boolean
): (MeterWindow & { model: string }) | null {
  // As routing reads the loaded student's profile (offeredTiers), so the meter names the tier a request starts on.
  const device = deviceMeter(loaded);
  for (const tier of preferredTiers(facts, { compact: !!device && compactLocalProfile({ ...device, toolCalling: device.toolMode }) })
    .order) {
    if (tier === 'local') {
      if (device) return device;
    } else if (!offline && tier === 'hosted') {
      return {
        model: recipientText({ provider: 'siteorigin', label: SITEORIGIN_AI_MODEL.label }),
        tokens: SITEORIGIN_AI_MODEL.contextWindow,
        assumed: false,
        toolMode: 'native',
        ...modelProfile('siteorigin')
      };
    } else if (!offline && tier === 'frontier' && frontier?.configured && isFrontierProvider(frontier.id)) {
      const id = models[frontier.id]?.trim() || frontier.models[0]?.id;
      const next = nextRecipient(frontier, { [frontier.id]: id });
      if (next) return { ...hostedWindow(next, frontier), model: recipientText(next) };
    }
  }
  return null;
}

/** About the tokens the next request would take before its reply: what comes before the messages, the replay and the draft. */
export function estimatedContext(input: {
  window: MeterWindow;
  pageTools: boolean;
  pageOnly?: boolean;
  /** It may change the whole site, and carries the general tools. */
  site?: boolean;
  /** Without the page tools, it is about one selected element the small selection tools cover (smallToolsCover). */
  selection?: boolean;
  history: readonly string[];
  draft: string;
}): number {
  return (
    requestOverhead(
      input.window.tokens,
      input.window.toolMode,
      input.pageTools,
      input.pageOnly,
      input.site,
      input.selection,
      input.window.prompt,
      input.window.toolSelection
    ) +
    input.history.reduce((sum, m) => sum + estimateTokens(m), 0) +
    estimateTokens(input.draft)
  );
}
