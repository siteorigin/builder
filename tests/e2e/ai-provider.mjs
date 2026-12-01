// Which cloud provider the live smoke test (`ai.mjs`) calls, and the key it needs.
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
