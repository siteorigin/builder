/** The real adviser has a separate role, credential and transport from every teacher, writer and judge. */
export const ASTRA = { host: 'openai', model: 'gpt-6.3-astra' } as const;
export type AstraEndpoint = typeof ASTRA & { key: string };

/** A driver launch only receives an adviser key for the sessions that explicitly requested it. */
export function astraEndpoint(key: string | undefined, teacherKey: string): AstraEndpoint | { refused: string } {
  const secret = key?.trim();
  if (!secret) return { refused: 'Frontier access needs OPENAI_API_KEY.' };
  if (secret === teacherKey || /^(fw[-_]|sk-ant-)/i.test(secret)) return { refused: 'Use a separate OpenAI key for the frontier adviser.' };
  return { ...ASTRA, key: secret };
}
