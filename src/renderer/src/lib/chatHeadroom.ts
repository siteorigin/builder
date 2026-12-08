import { replayedChoices, turnQuestions, type ChatMessage } from '@shared/api';
import type { ElementRef, ProjectState } from '@shared/types';
import { getTree } from '@engine/tree';
import { localContextWindow, type LocalToolMode } from '@shared/local';
import { localModelProfile, localWindow } from '@shared/local-models';
import { COMPACT_PAGE_TOOL_WINDOW_TOKENS, estimateTokens, FOCUSED_WINDOW_TOKENS } from '@shared/tokens';
import { MAX_REPLAYED_ANSWER } from '@shared/turn-model';
import { planReplay, summaryText } from '@shared/earlier-summary';

/**
 * Whether a message, such as a page's copy pasted whole, may be too long for a local model's context, said in the
 * composer before it is sent. The assistant's instructions, its tools and the editor context come first in every
 * request, and building a page from pasted copy repeats the copy in its tool call, so a draft gets at most half the
 * window. Only an estimate: the main process measures the real request, and refuses one that cannot fit.
 */

/**
 * About what the instructions, page tools and editor context take before the messages, by the tools a local model
 * gets: grammar-constrained JSON, or the small native set (a window under FOCUSED_WINDOW_TOKENS). From there up the full
 * native set takes about 17,000 tokens, under half the window, so the half is what counts. Measured on the business
 * starter's Home page and rounded up (tests/unit/chat-headroom.test.ts keeps them honest): the constrained one past 4,096
 * once its menu named the domains a small model asks for itself (#3863). `compactPage`: a This page request with the
 * small native set in a window of COMPACT_PAGE_TOOL_WINDOW_TOKENS or less, whose page tool takes its compact form (#3862).
 */
export const LOCAL_OVERHEAD_TOKENS = { constrained: 4608, focused: 11_264, compactPage: 9216 } as const;
/**
 * About what a request without the page tools takes before its message: a selection's, a component's or a question's.
 * Measured on an edit of Home's first section with the small native tools (the larger kind) and rounded up, with the
 * motion style the site takes from its theme (#3510). It grew from 3728 to 3961 with the style tools' filter layers,
 * blend mode and outline properties (#4522, #4800, #4806), to 3997 with the four corner radii (#4521), to 4043 with a grid's named areas and an item's area (#4599),
 * to 4068 with a font's OpenType features and variable axes in the style tools (#4845), and to 4096 with the clip shape
 * among the style properties (#4523), and to 4112 (4104 measured) with the four offsets, float and clear in place of one
 * offset (#4869) to 4120 with a grid's Row sizes and Extra column widths (#4598), and to 4194 with
 * the text column properties and their guidance (#4526).
 */
export const SMALL_OVERHEAD_TOKENS = 4194;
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
export function messageRoom(windowTokens: number, toolMode: LocalToolMode, pageTools = true, pageOnly = false): number {
  const half = Math.floor(windowTokens / 2);
  const small =
    pageOnly && windowTokens <= COMPACT_PAGE_TOOL_WINDOW_TOKENS ? LOCAL_OVERHEAD_TOKENS.compactPage : LOCAL_OVERHEAD_TOKENS.focused;
  const overhead = !pageTools
    ? SMALL_OVERHEAD_TOKENS
    : toolMode !== 'native'
      ? LOCAL_OVERHEAD_TOKENS.constrained
      : windowTokens < FOCUSED_WINDOW_TOKENS
        ? small
        : 0;
  return Math.max(0, Math.min(half, windowTokens - overhead - REPLY_TOKENS));
}

/**
 * Whether the small selection tools cover a selected element, so its request carries them rather than the general
 * tools: as the assistant decides it (selectionTools in src/agent/selection.ts, which tests keep this in step with). A
 * placed component with properties, or a text, image, button or icon; not a layout element, whose content lives in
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
  return !!node && ['text', 'image', 'link', 'icon'].includes(node.kind);
}

/**
 * The words a request replays of the conversation before it, as the assistant replays them: the summary of its older
 * messages, then the last messages, and in each earlier turn the questions it asked with their answers (a long answer
 * cut short) before its reply.
 */
export function replayedWords(messages: readonly ChatMessage[]): string[] {
  const { summary, recent } = planReplay(messages);
  return [
    ...(summary ? [summaryText(summary)] : []),
    ...recent.flatMap((m) => {
      const said = typeof m.text === 'string' ? m.text : '';
      if (m.role === 'user') return [said];
      // A transcript is read back from disk: anything malformed is left out, as the assistant leaves it out.
      const asked = turnQuestions(m).flatMap((q) =>
        typeof q?.text === 'string'
          ? [q.text, ...replayedChoices(q), typeof q.answered === 'string' ? q.answered.slice(0, MAX_REPLAYED_ANSWER) : '']
          : []
      );
      return [...asked, said];
    })
  ];
}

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
    input.pageOnly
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
