/**
 * Automatic routing (#3866): which tier takes a request, and which one a failing attempt hands it to. Pure, so every
 * decision can be tested as a table. The main process says which tiers are available (RouteOptions); the orchestrator
 * reads the request's facts from what the editor sent and the project, never from its words, so the same request
 * routes the same way in any language.
 */
import type { ChatContext } from '@shared/api';
import type { AiTier, FrontierProvider } from '@shared/ai-routing';
import { LOCAL_MODEL_PROFILES, localModelProfile } from '@shared/local-models';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { remoteServerHost, type Recipient } from '@shared/turn-model';
import { PROVIDER_MODELS } from './models';

/** One tier ready to take a request: the exact recipient it is opened with. */
export interface RouteTarget {
  tier: AiTier;
  recipient: Recipient;
}

/** The tiers available now, each as the recipient it is opened with, or null when it is not. */
export interface RouteOptions {
  /** A model fine-tuned for Builder (its profile asks for the lean prompt), chosen in Settings on a server on this computer. */
  local: Recipient | null;
  /** The free SiteOrigin AI tier: offered whenever AI features are on. */
  hosted: Recipient | null;
  /** The frontier model Settings name for automatic routing, when its provider has a key. Null: never automatically. */
  frontier: Recipient | null;
  /** The computer is offline (#5178): only `local` can be reached, and with none, nothing can. */
  offline?: true;
}

/** What the main process knows of the tiers it may offer. */
export interface TierFacts {
  /** AI features are on. */
  on: boolean;
  /** The computer is offline, as the system says (#5178): only a model on this computer can take a request. */
  offline?: boolean;
  /** The local model Settings choose, or the server offers first, and its server (`localServerKey`). */
  local: { model: string | null | undefined; server: string | null };
  /** The frontier provider Settings name for routing, the model Settings choose for it, and whether it has a key. */
  frontier: { provider: FrontierProvider | null; model: unknown; key: boolean };
}

/**
 * The tiers offered now. The local tier only for a model fine-tuned for Builder (its profile asks for the lean prompt,
 * the same entry that gives it that prompt) on a server on this computer; the free tier whenever AI is on; the
 * frontier only when Settings name one for routing and its provider has a key, so no request goes to a paid provider
 * the author did not choose for it.
 */
export function offeredTiers(f: TierFacts, profiles = LOCAL_MODEL_PROFILES): RouteOptions {
  if (!f.on) return { local: null, hosted: null, frontier: null };
  const { model, server } = f.local;
  const local: Recipient | null =
    model && server && !remoteServerHost(server) && localModelProfile(model, profiles).prompt === 'minimal'
      ? { provider: 'local', model, localServer: server }
      : null;
  const { provider, key } = f.frontier;
  const chosen = typeof f.frontier.model === 'string' ? f.frontier.model.trim() : '';
  const frontier: Recipient | null = provider && key ? { provider, model: chosen || PROVIDER_MODELS[provider][0].id } : null;
  if (f.offline) return { local, hosted: null, frontier: null, offline: true };
  return { local, hosted: { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id }, frontier };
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

export interface Route {
  start: RouteTarget;
  /** Where a failing attempt hands the request, once, after its changes are undone; null when nowhere. */
  escalate: RouteTarget | null;
  reason: RouteReason;
}

/** A selection of more layers than this is page-sized work for a small model. */
export const SMALL_SELECTIONS = 3;
/** Attached text past this is more than the smallest model is given to read. */
export const SMALL_ATTACHED_CHARS = 4000;
/** Design branches named together that make a request synthesis (#5178): combining them goes to the frontier model first. */
export const SYNTHESIS_BRANCHES = 2;

/**
 * The tier a request starts on, and where it may escalate. Whole-site work, building or rebuilding a component, code,
 * carrying on what a lower tier left undone, combining design branches the request names (#5178) and a request that
 * shows canvas screenshots (#4538) go to the frontier model when there is one; a bounded edit of a selection that names
 * no branch goes to the fine-tuned local model first; anything else to the free hosted tier. A tier that is not
 * available gives way to the next in that order. An edit that starts below the frontier may escalate to it (or, from
 * the local model with no frontier, to the free tier); a question never escalates, since it changes nothing to retry.
 * Null when no tier is available.
 */
export function chooseRoute(facts: RouteFacts, options: RouteOptions): Route | null {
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
  const small =
    facts.reach === 'selection' &&
    facts.selections <= SMALL_SELECTIONS &&
    facts.attachedChars <= SMALL_ATTACHED_CHARS &&
    facts.branches === 0;
  // One that names a branch is more than the smallest model is given: the frontier before it, when the free tier is not offered.
  const order: AiTier[] = complex
    ? ['frontier', 'hosted', 'local']
    : small
      ? ['local', 'hosted', 'frontier']
      : facts.branches > 0
        ? ['hosted', 'frontier', 'local']
        : ['hosted', 'local', 'frontier'];
  const target = (tier: AiTier): RouteTarget | null => {
    const recipient = options[tier];
    return recipient ? { tier, recipient } : null;
  };
  const start = order.map(target).find((t): t is RouteTarget => !!t);
  if (!start) return null;
  const escalate = !edit || start.tier === 'frontier' ? null : (target('frontier') ?? (start.tier === 'local' ? target('hosted') : null));
  return { start, escalate, reason };
}

/**
 * A request's facts from what the editor sent. `codeComponent`: the component it is about is a code component of the
 * project's own and Developer mode is on. `continuesLowerTier`: it carries on a lower tier's failed or unfinished turn.
 * `conversationId`: the conversation it is sent in, which naming alone never counts as a branch.
 */
export function routeFacts(
  context: ChatContext | undefined,
  opts: { codeComponent: boolean; continuesLowerTier: boolean; conversationId?: string | null }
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
    pictures: Array.isArray(context?.screenshots) && context.screenshots.length > 0,
    branches
  };
}
