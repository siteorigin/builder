/**
 * Automatic routing between the assistant's tiers (#3866), as the main process, the agent and the editor all name them.
 * The policy itself is in src/agent/routing.ts.
 */

/**
 * The tiers automatic routing chooses between: `local`, a model fine-tuned for Builder served on this computer;
 * `hosted`, the free SiteOrigin AI tier (#3865), fine-tuned too; `frontier`, a general model the author has a key for.
 * The two fine-tuned tiers get the lean prompt and a short list of tools, the frontier the whole prompt and every tool.
 */
export type AiTier = 'local' | 'hosted' | 'frontier';

/** The providers that can be the frontier tier: the ones with general models the author pays for with a key. */
export type FrontierProvider = 'openai' | 'anthropic';

export const FRONTIER_PROVIDERS: readonly FrontierProvider[] = ['openai', 'anthropic'];

export const isFrontierProvider = (v: unknown): v is FrontierProvider => v === 'openai' || v === 'anthropic';

/** How AppSettings.ai.routing is read: `automatic` routes each request, `fixed` sends every one to the chat's model. */
export type AiRouting = 'automatic' | 'fixed';

export const TIER_LABELS: Record<AiTier, string> = { local: 'Fine-tuned local', hosted: 'Free hosted', frontier: 'Frontier' };

/**
 * Why a lower tier's attempt was handed to a stronger one: `validation`, its changes kept failing their checks;
 * `stalled`, it ran out of steps or time, or stopped answering; `malformed`, its replies were not actions the app could
 * use; `unavailable`, its service could not take the request (busy, rate limited, its allowance used up, or
 * unreachable); `context`, the request did not fit its window.
 */
export type EscalationReason = 'validation' | 'stalled' | 'malformed' | 'unavailable' | 'context';

export const ESCALATION_REASONS: readonly EscalationReason[] = ['validation', 'stalled', 'malformed', 'unavailable', 'context'];

/** "… after its changes failed their checks": what happened to the lower tier, after its name. */
export const ESCALATION_TEXT: Record<EscalationReason, string> = {
  validation: 'its changes failed their checks',
  stalled: 'it ran out of steps or time',
  malformed: 'its replies could not be used',
  unavailable: 'it could not take the request',
  context: 'the request did not fit its context'
};
