import type { CodePropsTaken, SourceManifest } from '@shared/api';
import { api, getState } from '../store';

/** `props`: what the saved code takes from $props(), as the check read it. */
export type SaveOutcome =
  { ok: true; source: string; warnings?: string[]; props?: CodePropsTaken | null } | { ok: false; problems: string[] };

/** Said when AI features are on but no provider is set up, after the errors a save was refused on. */
export const CONNECT_AI_ADVICE = 'Connect an AI provider in App settings to have the AI suggest fixes for problems like these.';

/** Whether the AI can be asked to fix code: AI features on (#3385) and its provider set up. */
export function aiCanFix(): boolean {
  const s = getState();
  return s.settings?.ai?.enabled !== false && !!s.providers.find((p) => p.id === s.settings?.ai.provider)?.configured;
}

/**
 * Every code save goes through the app's checks, and only code that passes them is saved, exactly as written.
 * A save never sends the code to the AI (#4118): fixing it with the AI is the author's own choice (`fixCodeWithAi`),
 * and its fix is shown to them before anything is saved.
 */
export async function prepareCodeForSave(
  source: string,
  onStatus: (s: string | null) => void,
  alive: () => boolean = () => true,
  manifest?: SourceManifest
): Promise<SaveOutcome> {
  onStatus('Checking your code…');
  const check = await api.project.validateSource(source, manifest);
  onStatus(null);
  // The editor was closed while checking: start nothing more.
  if (!alive()) return { ok: false, problems: [] };
  const problems = check.diagnostics;
  if (!problems.length) return { ok: true, source, props: check.props };
  // Warnings alone are no reason to refuse: the user's code is saved exactly as written.
  if (check.ok)
    return { ok: true, source, warnings: problems.map((p) => (p.line ? `Line ${p.line}: ` : '') + p.message), props: check.props };
  const s = getState();
  // With AI features off (#3385) nothing suggests setting a provider up; with one set up, Fix with AI is offered beside Save.
  const advise = s.settings?.ai?.enabled !== false && !aiCanFix();
  return { ok: false, problems: advise ? [...check.errors, CONNECT_AI_ADVICE] : check.errors };
}

/** The AI's fix, offered to the author to look at before it goes anywhere near a save. */
export type AiFix = { ok: true; source: string; explanation: string } | { ok: false; cancelled?: boolean; message: string };

/** Asks the code-fixing agent for a fix of `source`. It changes nothing: the caller shows the fix and the author chooses. */
export async function fixCodeWithAi(source: string, definitionId?: string): Promise<AiFix> {
  const fix = await api.ai.fixCode(source, definitionId);
  if (fix.cancelled) return { ok: false, cancelled: true, message: fix.message ?? 'Canceled' };
  if (fix.ok && fix.source) return { ok: true, source: fix.source, explanation: fix.explanation ?? '' };
  return { ok: false, message: fix.message || 'The AI did not return a fix.' };
}
