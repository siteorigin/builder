import type { ProviderId, ProviderStatus } from '@shared/api';
import type { ElementRef, ProjectState } from '@shared/types';
import { getTree } from '@engine/tree';
import { localContextWindow, type LocalToolMode } from '@shared/local';
import { localModelProfile, localWindow, type PromptProfile } from '@shared/local-models';
import { modelProfile, type ToolSelection } from '@shared/ai-routing';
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
export const LOCAL_OVERHEAD_TOKENS = { constrained: 4608, focused: 15_872, site: 14_336, compactPage: 9216, compactSite: 8192 } as const;
/**
 * The same for a model fine-tuned for Builder (the `minimal` prompt profile) calling tools natively, as the free
 * SiteOrigin tier and a tuned local model do: its short system message, short tool descriptions and tool parameters
 * without descriptions (#5499), with the page tool's compact form in a This page request (`page`) and a Whole site one
 * (`site`) alike (#5494). Under FOCUSED_WINDOW_TOKENS with the small native set, measured as LOCAL_OVERHEAD_TOKENS are
 * and rounded up (4,483 and 4,202 measured; they were 6,907 and 9,714 before parameters lost their descriptions and
 * a first whole-site turn left brand, SEO and page management for request_tools to open, #5496); from there up with
 * the larger set, measured as FULL_OVERHEAD_TOKENS is (8,994 and 35,718 measured). The site ones with nothing
 * selected (tests/unit/chat-headroom.test.ts).
 */
export const MINIMAL_OVERHEAD_TOKENS = { page: 4608, site: 4352, widePage: 9216, wideSite: 35_840 } as const;
/**
 * About what a request without the page tools takes before its message: a component's, a post's, a layout's or a
 * question's, and a selection's with the full style tool (a native model's from FOCUSED_WINDOW_TOKENS up).
 * Measured on an edit of Home's first section with the small native tools (the larger kind) and rounded up, with the
 * motion style the site takes from its theme (#3510). It grew from 3728 to 3961 with the style tools' filter layers,
 * blend mode and outline properties (#4522, #4800, #4806), to 3997 with the four corner radii (#4521), to 4043 with a grid's named areas and an item's area (#4599),
 * to 4068 with a font's OpenType features and variable axes in the style tools (#4845), and to 4096 with the clip shape
 * among the style properties (#4523), and to 4112 (4104 measured) with the four offsets, float and clear in place of one
 * offset (#4869) to 4120 with a grid's Row sizes and Extra column widths (#4598), to 4194 with the text column
 * properties and their guidance (#4526), and to 4202 with background layers in place of one picture and background clip
 * among the style properties (#4602, 5 measured over the 4120 before it), and to 4370 (4362 measured) with the
 * transform stack, its origins, perspective and back face (#4925), and to 4551 (4543 measured) with text decoration,
 * text shadow, wrapping and truncation (#4525), and to 4691 (4683 measured) with the transition list in place of the
 * preset words (#5022), and to 4741 (4733 measured) with the Split hero's Proportions and its Copy and Image container
 * parts (#4903). A small model's selection takes SMALL_OVERHEAD_TOKENS since #5306.
 */
export const NARROW_OVERHEAD_TOKENS = 4741;
/**
 * About what a small model's request about one selected element the small selection tools cover takes before its
 * message (smallToolsCover): its style tool offers the core properties alone until the run asks for advanced_styles
 * (#5306), down from NARROW_OVERHEAD_TOKENS. Measured as that one was, on an edit of Home's first section with the small
 * native tools, and rounded up (3106 measured), and to 3156 (3142 measured) with the Wide screen size (#5384).
 */
export const SMALL_OVERHEAD_TOKENS = 3156;
/**
 * What a request with the page tools is charged with the small native set (a window under FOCUSED_WINDOW_TOKENS): a
 * fine-tuned model's page or site request its own reserve, and a general model's This page request in a small window the
 * compact page tool's.
 */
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
  /** The request may change the whole site (Whole site): a fine-tuned model's takes the compact page tool too (#5494). */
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
  prompt: PromptProfile = 'full'
): number {
  const half = Math.floor(windowTokens / 2);
  const overhead = !pageTools
    ? narrowOverhead(windowTokens, toolMode, selection)
    : toolMode !== 'native'
      ? LOCAL_OVERHEAD_TOKENS.constrained
      : windowTokens < FOCUSED_WINDOW_TOKENS
        ? smallPageOverhead(windowTokens, pageOnly, site, prompt)
        : 0;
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
    profile.prompt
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

/** Full-schema, wide-window local models. The frontier profiles below start with fewer tools even
 * when they have a large window. Re-measure on the business starter in chat-headroom.test.ts. */
export const FULL_OVERHEAD_TOKENS = 36_480;
export const SITE_OVERHEAD_TOKENS = 91_456;
const PROGRESSIVE_OVERHEAD = { selection: 3584, page: 9728, site: 11_264 } as const;
const HOSTED_OVERHEAD = { selection: 2048, page: 4608, site: 5120 } as const;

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
    if (!pageTools) return selection ? SMALL_OVERHEAD_TOKENS : NARROW_OVERHEAD_TOKENS;
    if (toolMode !== 'native') return LOCAL_OVERHEAD_TOKENS.constrained;
    return smallPageOverhead(windowTokens, pageOnly, site, prompt);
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
  /** The system message and tools the model is asked with: `minimal` for one fine-tuned for Builder (#3862, #5494). */
  prompt: PromptProfile;
  toolSelection?: ToolSelection;
}

/** A hosted model the app does not list is taken to have this window, as the assistant takes it (agent/models.ts). */
export const UNLISTED_MODEL_WINDOW = 128_000;

/**
 * The window of the model the next message goes to: a listed hosted model's own, the free tier's for a chat that routes
 * automatically (whose recipient is that tier until it sends), and for a local model the smaller of the size set in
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
  const profile = modelProfile(next.provider);
  const listed = provider?.models.find((m) => m.id === next.id) ?? (next.id === null ? provider?.models[0] : undefined);
  const tokens = listed?.contextWindow;
  return typeof tokens === 'number' && tokens > 0
    ? { tokens, assumed: next.id === null, toolMode: 'native', ...profile }
    : { tokens: UNLISTED_MODEL_WINDOW, assumed: true, toolMode: 'native', ...profile };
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
