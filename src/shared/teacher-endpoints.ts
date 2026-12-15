/**
 * The models that teach (#4919, src/agent/teacher.ts), and the hosts they are reached on: open-weight models whose
 * outputs may train SiteOrigin Studio's own students, served by an OpenAI-compatible host. OpenAI and Anthropic never
 * teach, and never judge (scripts/learning/judge.ts): their terms forbid using their outputs, or their selection and
 * scoring of training data, to train a model that could stand in for theirs. Moonshot's own API forbids it for Kimi
 * too, so Kimi is reached through a host that runs its open weights.
 *
 * A launch names its teacher with SITEORIGIN_TEACHER_BASE_URL and SITEORIGIN_TEACHER_MODEL, and the judge its model
 * with SITEORIGIN_JUDGE_BASE_URL and SITEORIGIN_JUDGE_MODEL: only a host and model listed here is used, so a recording
 * says which open model wrote it and nothing else can be mistaken for one.
 *
 * This module imports nothing: the test driver and teacher scripts load it under plain Node, which resolves no
 * extensionless import.
 */

export type TeacherHostId = 'fireworks' | 'together' | 'deepseek';

/**
 * How a launch teaches, chosen per launch (SITEORIGIN_TEACHER_MODE, or a driver session's `teacher.mode`): `strong`, the
 * most capable open model (Kimi K3.1 Pro on Fireworks), for complex tasks; `fast`, DeepSeek V4.1 Flash 1214 on
 * Fireworks, for simpler ones at a fraction of the cost (MODE_TEACHERS). Either way the judge filters what it recorded afterwards.
 */
export type TeacherMode = 'strong' | 'fast';
export const TEACHER_MODES: readonly TeacherMode[] = ['strong', 'fast'];

export interface TeacherHost {
  id: TeacherHostId;
  name: string;
  baseURL: string;
  /** The environment variable that holds this host's key, read when the role's own variable is not set. */
  keyEnv: string;
  /** The models this host serves that may teach, and those that may judge, by the IDs the host gives them. */
  teachers: readonly string[];
  /** The model that teaches in each mode on this host, where it serves one. */
  modes: Partial<Record<TeacherMode, string>>;
  judges: readonly string[];
}

export const KIMI_FIREWORKS = 'accounts/fireworks/models/kimi-k3p1-pro';
export const KIMI_TOGETHER = 'moonshotai/Kimi-K3.1-Pro';
/** DeepSeek's own API: whichever V4.1 Flash release it serves, 1214 since 2026-12-14. */
export const DEEPSEEK_FLASH = 'deepseek-flash';
/** DeepSeek V4.1 Flash 1214: it passed 21 of 23 `eval:agent` cases where 1017 passed 19 (2026-12-15). */
export const DEEPSEEK_FLASH_FIREWORKS = 'accounts/fireworks/models/deepseek-v4p1-flash-1214';
/** The 1017 release it replaced as the fast teacher, still served and still allowed to teach and judge. */
export const DEEPSEEK_FLASH_1017_FIREWORKS = 'accounts/fireworks/models/deepseek-v4p1-flash-1017';

export const TEACHER_HOSTS: readonly TeacherHost[] = [
  {
    id: 'fireworks',
    name: 'Fireworks',
    baseURL: 'https://api.fireworks.ai/inference/v1',
    keyEnv: 'FIREWORKS_API_KEY',
    teachers: [KIMI_FIREWORKS, DEEPSEEK_FLASH_FIREWORKS, DEEPSEEK_FLASH_1017_FIREWORKS],
    modes: { strong: KIMI_FIREWORKS, fast: DEEPSEEK_FLASH_FIREWORKS },
    judges: [KIMI_FIREWORKS, DEEPSEEK_FLASH_FIREWORKS, DEEPSEEK_FLASH_1017_FIREWORKS]
  },
  {
    // The strong teacher's host, for Kimi K3.1 Pro alone.
    id: 'together',
    name: 'Together',
    baseURL: 'https://api.together.xyz/v1',
    keyEnv: 'TOGETHER_API_KEY',
    teachers: [KIMI_TOGETHER],
    modes: { strong: KIMI_TOGETHER },
    judges: [KIMI_TOGETHER]
  },
  {
    // DeepSeek's own terms allow its outputs to train other models. Its servers are in China. `deepseek-flash` is
    // whichever Flash release DeepSeek serves (1214 since 2026-12-14), so a recording names no release; prices halve
    // off-peak (outside 01:00-04:00 and 06:00-10:00 UTC on weekdays).
    id: 'deepseek',
    name: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/v1',
    keyEnv: 'DEEPSEEK_API_KEY',
    teachers: [DEEPSEEK_FLASH],
    modes: { fast: DEEPSEEK_FLASH },
    judges: [DEEPSEEK_FLASH, 'deepseek-v4-pro']
  }
];

export const TEACHER_ENV = {
  baseURL: 'SITEORIGIN_TEACHER_BASE_URL',
  model: 'SITEORIGIN_TEACHER_MODEL',
  key: 'SITEORIGIN_TEACHER_API_KEY',
  /** `strong` or `fast` (TeacherMode): which of the host's models teaches, unless SITEORIGIN_TEACHER_MODEL names one. */
  mode: 'SITEORIGIN_TEACHER_MODE',
  /** A note for the teacher alone, added to its system message (a hindsight note on a second attempt). */
  note: 'SITEORIGIN_TEACHER_NOTE',
  /**
   * `low` or `high`: record the hosted model's runs with frontier access at that budget (@agent/frontier-consult):
   * consult_frontier is offered, and its questions go to the strong teacher standing in for the frontier model
   * (readConsultEndpoint).
   */
  frontier: 'SITEORIGIN_TEACHER_FRONTIER'
} as const;

export const JUDGE_ENV = {
  baseURL: 'SITEORIGIN_JUDGE_BASE_URL',
  model: 'SITEORIGIN_JUDGE_MODEL',
  key: 'SITEORIGIN_JUDGE_API_KEY'
} as const;

/**
 * The teacher each mode uses unless the launch names a host (SITEORIGIN_TEACHER_BASE_URL): Kimi K3.1 Pro on Fireworks
 * for `strong`, DeepSeek V4.1 Flash 1214 on Fireworks for `fast`. The judge is the strong one unless named.
 */
export const MODE_TEACHERS: Readonly<Record<TeacherMode, { host: TeacherHostId; model: string }>> = {
  strong: { host: 'fireworks', model: KIMI_FIREWORKS },
  // The same 1214 release DeepSeek serves, at DeepSeek's off-peak price at every hour.
  fast: { host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS }
};

/**
 * Who answers consult_frontier in a teacher launch with frontier access (TEACHER_ENV.frontier), standing in for the
 * frontier model a hosted run would ask: the strong teacher, Kimi K3.1 Pro on Fireworks, whatever model teaches the
 * launch, so a frontier model's answer never enters training data. Its key is the host's own variable alone
 * (`TOGETHER_API_KEY`): SITEORIGIN_TEACHER_API_KEY is the teacher's, which may be another host's.
 */
export function readConsultEndpoint(
  env: Record<string, string | undefined>,
  keyProblem: (key: string) => string | null
): TeacherEndpoint | { refused: string } {
  const { host: id, model } = MODE_TEACHERS.strong;
  const host = TEACHER_HOSTS.find((h) => h.id === id)!;
  const key = env[host.keyEnv]?.trim();
  if (!key) return { refused: `no key for ${host.name}, where ${model} stands in for the frontier model: set ${host.keyEnv}.` };
  if (keyProblem(key))
    return { refused: `the key for ${host.name} looks like an OpenAI or Anthropic key, which is never sent to another host.` };
  return { host: host.id, model, baseURL: host.baseURL, key };
}

/** Which open model wrote a recording: its host and its ID there. */
export interface TeacherEndpointId {
  host: TeacherHostId;
  model: string;
}

/** A teacher or judge ready to be sent to: its host, model and key. The key never leaves the main process or a script. */
export interface TeacherEndpoint extends TeacherEndpointId {
  baseURL: string;
  key: string;
}

export const teacherHostName = (id: TeacherHostId) => TEACHER_HOSTS.find((h) => h.id === id)?.name ?? id;

/** The server key a teacher's turns are recorded with (TurnModel.localServer), which no Settings server can have. */
export const teacherServerKey = (host: TeacherHostId) => `teacher:${host}`;

const trimmed = (url: string) => url.trim().replace(/\/+$/, '');

/** The host listed for `baseURL`, compared without a trailing slash, or undefined. */
export const teacherHost = (baseURL: string): TeacherHost | undefined => TEACHER_HOSTS.find((h) => h.baseURL === trimmed(baseURL));

/** The mode `id`'s model teaches in on its host, or null for one named outright that is neither. */
export function teacherModeOf(id: TeacherEndpointId): TeacherMode | null {
  const modes = TEACHER_HOSTS.find((h) => h.id === id.host)?.modes ?? {};
  return TEACHER_MODES.find((m) => modes[m] === id.model) ?? null;
}

/** Whether `id` names a host and model listed for `role`. */
export function isApprovedEndpoint(id: unknown, role: 'teacher' | 'judge' = 'teacher'): id is TeacherEndpointId {
  if (!id || typeof id !== 'object') return false;
  const { host, model } = id as Partial<TeacherEndpointId>;
  const listed = TEACHER_HOSTS.find((h) => h.id === host);
  return !!listed && typeof model === 'string' && (role === 'teacher' ? listed.teachers : listed.judges).includes(model);
}

/**
 * The teacher (or judge) the environment names, with its key, or why it cannot be used. Unless a base URL names the
 * host, the mode's own teacher is used (MODE_TEACHERS: Kimi K3.1 Pro on Fireworks, or DeepSeek V4.1 Flash 1214 on Fireworks);
 * a named host teaches with its model for the mode. The key is the role's own variable, else the host's
 * (`TOGETHER_API_KEY`, `DEEPSEEK_API_KEY`). The answer
 * never holds the key's value in its words. `keyProblem` is @shared/local's localKeyProblem, passed in by every caller
 * (this module imports nothing), so a key that looks like OpenAI's or Anthropic's is never sent to another host.
 */
export function readTeacherEndpoint(
  env: Record<string, string | undefined>,
  role: 'teacher' | 'judge',
  keyProblem: (key: string) => string | null
): TeacherEndpoint | { refused: string } {
  const vars = role === 'teacher' ? TEACHER_ENV : JUDGE_ENV;
  // A teacher's mode picks its host and model unless a host is named; the judge is the strong model unless named.
  const mode = (role === 'teacher' ? env[TEACHER_ENV.mode]?.trim() : '') || 'strong';
  if (!TEACHER_MODES.includes(mode as TeacherMode)) return { refused: `${TEACHER_ENV.mode} must be one of ${TEACHER_MODES.join(', ')}.` };
  const named = env[vars.baseURL]?.trim();
  const host = named ? teacherHost(named) : TEACHER_HOSTS.find((h) => h.id === MODE_TEACHERS[mode as TeacherMode].host);
  if (!host)
    return {
      refused: `${vars.baseURL} must be one of ${TEACHER_HOSTS.map((h) => h.baseURL).join(', ')}: only open models on those hosts may ${role === 'teacher' ? 'teach' : 'judge'}.`
    };
  const model = env[vars.model]?.trim() || host.modes[mode as TeacherMode];
  if (!model) return { refused: `${host.name} serves no ${mode} teacher: name one with ${vars.model}, or choose another host.` };
  const models = role === 'teacher' ? host.teachers : host.judges;
  if (!models.includes(model)) return { refused: `${vars.model} must be one of ${models.join(', ')} on ${host.name}.` };
  // The role's own key goes only with the host it names: a mode that picks its host takes that host's key, so a key
  // set for one host never reaches another.
  const key = (named ? env[vars.key]?.trim() : '') || env[host.keyEnv]?.trim();
  if (!key) return { refused: `no key for ${host.name}: set ${host.keyEnv}${named ? ` or ${vars.key}` : ''}.` };
  // An OpenAI or Anthropic key pasted in the wrong place is never sent to another host.
  if (keyProblem(key))
    return { refused: `the key for ${host.name} looks like an OpenAI or Anthropic key, which is never sent to another host.` };
  return { host: host.id, model, baseURL: host.baseURL, key };
}
