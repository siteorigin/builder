/** Declared before recording on an isolated Welcome fixture. These labels are for review and
 * retrieval only. Neither model acting in the app gets to see the expected response type. */
export const PROJECT_TASKS = [
  'project-open',
  'project-resume',
  'project-recent',
  'project-find',
  'project-ambiguous',
  'project-missing',
  'project-unknown'
] as const;
export type ProjectTask = (typeof PROJECT_TASKS)[number];
export function isProjectTask(value: unknown): value is ProjectTask {
  return PROJECT_TASKS.some((task) => task === value);
}

export const WELCOME_TASKS = [
  ...PROJECT_TASKS,
  'theme-discovery',
  'theme-mixed',
  'theme-clarify',
  'welcome-editor',
  'welcome-off-topic',
  'welcome-help'
] as const;
export type WelcomeTask = (typeof WELCOME_TASKS)[number];

export function isWelcomeTask(value: unknown): value is WelcomeTask {
  return WELCOME_TASKS.some((task) => task === value);
}

export function isWelcomeReply(
  value: unknown
): value is Extract<WelcomeTask, 'theme-clarify' | 'welcome-editor' | 'welcome-off-topic' | 'welcome-help'> {
  return value === 'theme-clarify' || value === 'welcome-editor' || value === 'welcome-off-topic' || value === 'welcome-help';
}

export type BaseReply = 'base-off-topic' | 'base-off-topic-ask';
export function isBaseReply(value: unknown): value is BaseReply {
  return value === 'base-off-topic' || value === 'base-off-topic-ask';
}
export type TrainingTask = WelcomeTask | BaseReply;
/** A label on a different surface must never change that surface's review rules. */
export function trainingTaskFor(mode: unknown, label: unknown): TrainingTask | undefined {
  if (mode === 'welcome' && isWelcomeTask(label)) return label;
  if (mode === 'ask' && label === 'base-off-topic-ask') return label;
  if ((mode === 'site' || mode === 'page') && label === 'base-off-topic') return label;
  return undefined;
}
