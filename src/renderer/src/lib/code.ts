import type { CodePropsTaken, SourceManifest } from '@shared/api';
import { api, getState } from '../store';

/** `props`: what the saved code takes from $props(), as the check read it. */
export type SaveOutcome =
  { ok: true; source: string; warnings?: string[]; props?: CodePropsTaken | null } | { ok: false; problems: string[] };

/** Said when AI features are on but no provider is set up, after the errors a save was refused on. */
export const CONNECT_AI_ADVICE = 'Connect an AI provider in App settings to have the AI suggest fixes for problems like these.';

/** A code repair has no chat pick. Match orchestratorAdapter's default recipient,
 * including a fixed offline editor even when no provider key was saved. */
export function codeFixRecipient(s: ReturnType<typeof getState>) {
  const ai = s.settings?.ai;
  if (!ai || ai.enabled === false) return null;
  if (ai.routing === 'fixed' && ai.editorModel) return ai.editorModel;
  return s.providers.some((p) => p.id === ai.provider && p.configured) ? 'provider' : null;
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
  const advise = s.settings?.ai?.enabled !== false && !codeFixRecipient(s);
  return { ok: false, problems: advise ? [...check.errors, CONNECT_AI_ADVICE] : check.errors };
}

/** The AI's fix, offered to the author to look at before it goes anywhere near a save. */
export type AiFix = { ok: true; source: string; explanation: string } | { ok: false; cancelled?: boolean; message: string };

/** Asks the code-fixing agent for a fix of `source`. It changes nothing: the caller shows the fix and the author chooses. */
export async function fixCodeWithAi(source: string, manifest?: SourceManifest): Promise<AiFix> {
  const fix = await api.ai.fixCode(source, manifest);
  if (fix.cancelled) return { ok: false, cancelled: true, message: fix.message ?? 'Canceled' };
  if (fix.ok && fix.source) return { ok: true, source: fix.source, explanation: fix.explanation ?? '' };
  return { ok: false, message: fix.message || 'The AI did not return a fix.' };
}
