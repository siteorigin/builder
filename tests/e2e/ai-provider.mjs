// Which cloud provider the live smoke test (`ai.mjs`) calls, the key it needs, and which of its cases run.
const KEY_VARS = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' };

/** The provider `env.PROVIDER` names (OpenAI by default) and its key. Throws before anything launches when either is unusable. */
export function liveProvider(env) {
  const provider = env.PROVIDER || 'openai';
  if (!Object.hasOwn(KEY_VARS, provider)) throw new Error(`ai.mjs: PROVIDER is "openai" or "anthropic", not "${provider}".`);
  const variable = KEY_VARS[provider];
  const key = env[variable]?.trim();
  if (!key) throw new Error(`ai.mjs needs ${variable} in the environment; it calls the real ${provider} provider.`);
  return { provider, variable, key };
}

/** Keep the default unless the caller explicitly picks another entry from this provider's menu. */
export function liveModel(env, models) {
  const id = env.AI_TEST_MODEL?.trim();
  const model = id ? models.find((m) => m.id === id) : models[0];
  if (!model) throw new Error(`ai.mjs: AI_TEST_MODEL must be one of ${models.map((m) => m.id).join(', ')}.`);
  return model;
}

/** Each ONLY value and the cases it runs: A01 and A02 when it is unset, and every other case only when it is named. */
const CASES = {
  both: ['targeted', 'multi'],
  targeted: ['targeted'],
  multi: ['multi'],
  'table-managed': ['table-managed'],
  'table-code': ['table-code']
};

/** The cases `env.ONLY` names. Throws on any other value, before a key is read or the app launches. */
export function liveCases(env) {
  const only = env.ONLY || 'both';
  if (!Object.hasOwn(CASES, only)) throw new Error(`ai.mjs: ONLY is one of ${Object.keys(CASES).join(', ')}, not "${only}".`);
  return CASES[only];
}
