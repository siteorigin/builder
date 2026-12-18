/**
 * Automatic routing (#3866): which tier takes a request, and which one a failing attempt hands it to. Pure, so every
 * decision can be tested as a table. The main process says which tiers are available (RouteOptions); the orchestrator
 * reads the request's facts from what the editor sent and the project, never from its words, so the same request
 * routes the same way in any language.
 */
import { compactLocalProfile, preferredTiers, type RouteFacts, type RouteReason } from '@shared/chat-route';
import type { AiTier, FrontierProvider } from '@shared/ai-routing';
import { isLocalStudent, STUDENT_PROFILE, studentModel, type LocalStudent } from '@shared/ai-students';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import type { Recipient } from '@shared/turn-model';
import { PROVIDER_MODELS } from './models';

/** One tier ready to take a request: the exact recipient it is opened with. */
export interface RouteTarget {
  tier: AiTier;
  recipient: Recipient;
}

/** The tiers available now, each as the recipient it is opened with, or null when it is not. */
export interface RouteOptions {
  /** An on-device student while the app has its weights loaded. */
  local: Recipient | null;
  /**
   * The local model's profile declares native tool calls with the compact tool set (#5501): it may take a bounded question
   * or one page's edit first, not only a small selection.
   */
  localCompact?: true;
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
  /** A fine-tune SiteOrigin Studio's own loader has ready on this computer. */
  local: LocalStudent | null;
  /** Only the downloaded editor supports this mode. Never forward it on escalation. */
  editorThinking?: boolean;
  /** The frontier provider Settings name for routing, the model Settings choose for it, and whether it has a key. */
  frontier: { provider: FrontierProvider | null; model: unknown; key: boolean };
}

/**
 * The tiers offered now. The local tier only for a model loaded by SiteOrigin Studio, the free tier whenever AI is on, and the
 * frontier only when Settings name one for routing and its provider has a key, so no request goes to a paid provider
 * the author did not choose for it.
 */
export function offeredTiers(f: TierFacts): RouteOptions {
  if (!f.on) return { local: null, hosted: null, frontier: null };
  const local: Recipient | null = isLocalStudent(f.local)
    ? { provider: 'local', model: studentModel(f.local), onDevice: f.local, ...(f.editorThinking ? { deviceThinking: true as const } : {}) }
    : null;
  const compact = local && compactLocalProfile(STUDENT_PROFILE) ? { localCompact: true as const } : {};
  const { provider, key } = f.frontier;
  const chosen = typeof f.frontier.model === 'string' ? f.frontier.model.trim() : '';
  const frontier: Recipient | null = provider && key ? { provider, model: chosen || PROVIDER_MODELS[provider][0].id } : null;
  if (f.offline) return { local, ...compact, hosted: null, frontier: null, offline: true };
  return { local, ...compact, hosted: { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id }, frontier };
}

export interface Route {
  start: RouteTarget;
  /** Where a failing attempt hands the request, once, after its changes are undone; null when nowhere. */
  escalate: RouteTarget | null;
  reason: RouteReason;
}

/**
 * The tier a request starts on, and where it may escalate. Whole-site work, building or rebuilding a component, code,
 * carrying on what a lower tier left undone, combining design branches the request names (#5178) and a request that
 * shows canvas screenshots (#4538) go to the frontier model when there is one; a bounded edit of a selection that names
 * no branch goes to the fine-tuned local model first, as do a bounded question and one page's edit when its profile is
 * native and compact (#5501); anything else to the free hosted tier. A tier that is not
 * available gives way to the next in that order. An edit that starts below the frontier may escalate to it (or, from
 * the local model with no frontier, to the free tier); a question never escalates, since it changes nothing to retry.
 * Null when no tier is available.
 */
export function chooseRoute(facts: RouteFacts, options: RouteOptions): Route | null {
  const { order, reason } = preferredTiers(facts, { compact: !!options.local && options.localCompact === true });
  const edit = facts.mode === 'edit';
  const target = (tier: AiTier): RouteTarget | null => {
    const recipient = options[tier];
    return recipient ? { tier, recipient } : null;
  };
  const start = order.map(target).find((t): t is RouteTarget => !!t);
  if (!start) return null;
  const escalate = !edit || start.tier === 'frontier' ? null : (target('frontier') ?? (start.tier === 'local' ? target('hosted') : null));
  return { start, escalate, reason };
}
