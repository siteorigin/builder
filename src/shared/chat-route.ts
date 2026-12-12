/** The agent and the composer estimate the first tier from the same request, independently of the language used. */
import type { ChatContext, ChatMessage } from './api';
import type { AiTier } from './ai-routing';
import { readTurnModel } from './turn-model';

/** A message that only asks to carry on with the previous request, as the Continue button sends it. */
export const CONTINUE = /^\s*(please )?(continue|carry on|keep going|go on|resume|finish( it| the rest| up)?)( please)?[\s.!]*$/i;

export function continuesLowerTier(text: string, earlier: readonly ChatMessage[]): boolean {
  if (!CONTINUE.test(text)) return false;
  const last = earlier.findLast((m) => m.role === 'assistant' && !m.guest);
  const tier = last ? readTurnModel(last.model)?.tier : undefined;
  const unfinished = last?.result?.status === 'failed' || last?.result?.status === 'partial' || last?.result?.incomplete === true;
  return !!tier && tier !== 'frontier' && unfinished;
}

/** What a request asks for, as far as routing goes. */
export interface RouteFacts {
  mode: 'edit' | 'ask';
  /** How far it may reach: the selected layers, one page (or entry, layout or component design), or the whole site. */
  reach: 'selection' | 'page' | 'site';
  /** Layers selected together (1 for one element, 0 for none). */
  selections: number;
  /** Builds a new component, or makes a theme component the author's own. */
  build: boolean;
  /** Changes a code component of the project's own, with Developer mode on, so the change may be its source. */
  code: boolean;
  /** Carries on ("continue") a request a lower tier left failed or unfinished. */
  continuesLowerTier: boolean;
  /** Characters of text files attached to the message. */
  attachedChars: number;
  /**
   * Characters of the message itself (#5501): a question or a page's edit starts on the local model only when it and
   * its attachments are short enough for the smallest model to read. Absent: not counted.
   */
  messageChars?: number;
  /** The message shows canvas screenshots (#4538), which only a model that sees pictures can read. */
  pictures: boolean;
  /**
   * Other conversations, design branches, the request names with `@` (#5174): working from one is more than the
   * smallest model is given, and combining several is synthesis (#5178).
   */
  branches: number;
}

/** Why the request starts where it does, for tests and learning mode. */
export type RouteReason = 'whole-site' | 'build' | 'code' | 'continue' | 'synthesis' | 'selection' | 'page' | 'question';

/** A selection of more layers than this is page-sized work for a small model. */
export const SMALL_SELECTIONS = 3;
/** Attached text past this is more than the smallest model is given to read. */
export const SMALL_ATTACHED_CHARS = 4000;
/** Design branches named together that make a request synthesis (#5178): combining them goes to the frontier model first. */
export const SYNTHESIS_BRANCHES = 2;

/** What routing knows of the local tier's model, beyond its being there. */
export interface LocalTierProfile {
  /**
   * The local model's profile declares native tool calls with the compact tool set (#5501): a fine-tune that can take
   * a question or one page's edit, not only a small selection, before the larger tiers.
   */
  compact?: boolean;
}

/** Whether a model's profile is one a question or a page's edit can start on locally (LocalTierProfile.compact). */
export function compactLocalProfile(p: { toolCalling?: string; toolSelection?: string } | null | undefined): boolean {
  return p?.toolCalling === 'native' && p.toolSelection === 'compact';
}

export function preferredTiers(facts: RouteFacts, local: LocalTierProfile = {}): { order: AiTier[]; reason: RouteReason } {
  const edit = facts.mode === 'edit';
  const reason: RouteReason = !edit
    ? 'question'
    : facts.reach === 'site'
      ? 'whole-site'
      : facts.build
        ? 'build'
        : facts.code
          ? 'code'
          : facts.continuesLowerTier
            ? 'continue'
            : facts.branches >= SYNTHESIS_BRANCHES
              ? 'synthesis'
              : facts.reach === 'selection'
                ? 'selection'
                : 'page';
  // Screenshots go to the frontier model first (#4538): the fine-tuned tiers read text only.
  const complex =
    reason === 'whole-site' || reason === 'build' || reason === 'code' || reason === 'continue' || reason === 'synthesis' || facts.pictures;
  // A branch's digest and what it changed are more than the smallest model is given to read, for a question too.
  const bounded = facts.selections <= SMALL_SELECTIONS && facts.attachedChars <= SMALL_ATTACHED_CHARS && facts.branches === 0;
  // A local model whose profile is native and compact takes a bounded question, at any reach, and one page's edit too
  // (#5501); any other takes only a small selection.
  const short = facts.attachedChars + (facts.messageChars ?? 0) <= SMALL_ATTACHED_CHARS;
  const small = bounded && (facts.reach === 'selection' || (!!local.compact && short && (reason === 'question' || reason === 'page')));
  // One that names a branch is more than the smallest model is given: the frontier before it, when the free tier is not offered.
  const order: AiTier[] = complex
    ? ['frontier', 'hosted', 'local']
    : small
      ? ['local', 'hosted', 'frontier']
      : facts.branches > 0
        ? ['hosted', 'frontier', 'local']
        : ['hosted', 'local', 'frontier'];
  return { order, reason };
}

/**
 * A request's facts from what the editor sent. `codeComponent`: the component it is about is a code component of the
 * project's own and Developer mode is on. `continuesLowerTier`: it carries on a lower tier's failed or unfinished turn.
 * `conversationId`: the conversation it is sent in, which naming alone never counts as a branch.
 */
export function routeFacts(
  context: ChatContext | undefined,
  opts: { codeComponent: boolean; continuesLowerTier: boolean; conversationId?: string | null; text?: string }
): RouteFacts {
  const mode = context?.mode === 'ask' ? 'ask' : 'edit';
  const selections = context?.selection ? 1 + (context.additionalSelections?.length ?? 0) : 0;
  // A request sent before its scope could be chosen was limited to its selection when it had one, and could change the
  // whole site otherwise. An entry, a collection layout or a component's design is one thing, as a page is; the SEO
  // view's site-wide requests reach the site.
  const reach: RouteFacts['reach'] =
    context?.scope === 'site' || context?.seo
      ? 'site'
      : context?.scope === 'page' || context?.post || context?.template || context?.component
        ? 'page'
        : context?.scope === 'selection' || selections
          ? 'selection'
          : mode === 'ask'
            ? 'page'
            : 'site';
  const attachedChars = (context?.textFiles ?? []).reduce((n, f) => n + (typeof f.text === 'string' ? f.text.length : 0), 0);
  const named = new Set(
    (Array.isArray(context?.mentions) ? context.mentions : []).flatMap((m) => (m?.kind === 'conversation' ? [m.conversationId] : []))
  );
  // The conversation it is sent in is a design too once another is named with it ("Combine @Here and @There").
  const others = [...named].filter((id) => id !== opts.conversationId).length;
  const branches = others && opts.conversationId && named.has(opts.conversationId) ? others + 1 : others;
  return {
    mode,
    reach,
    selections,
    build: context?.task === 'component' || context?.task === 'rebuild',
    code: opts.codeComponent,
    continuesLowerTier: opts.continuesLowerTier,
    attachedChars,
    messageChars: typeof opts.text === 'string' ? opts.text.length : 0,
    pictures: Array.isArray(context?.screenshots) && context.screenshots.length > 0,
    branches
  };
}
