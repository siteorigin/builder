import type { AppSettings, ProviderId, ProviderStatus } from '@shared/api';
import type { LocalStudent } from '@shared/ai-students';
import type { EditorModelStatus } from '@shared/editor-models';

/**
 * Whether AI features are on (#3385), the app-wide switch at the top of App settings › AI assistant. Off, every AI
 * control goes (the AI column and its rail button, Edit with AI, Write and Fix with AI, the AI commands, the shortcut)
 * and the main process sends nothing to any provider. Settings not loaded yet count as on, as the default is.
 */
export const aiFeaturesOn = (s: { settings?: Pick<AppSettings, 'ai'> | null }): boolean => s.settings?.ai?.enabled !== false;

/**
 * Whether no AI provider is connected yet: none has a key saved, a local server has not failed its check, and the free
 * SiteOrigin tier, offered to everyone, isn't the one chosen (#3865). The providers not read yet count as connected, so
 * nothing is said before it is known.
 */
export const aiUnconnected = (providers: ProviderStatus[], chosen?: ProviderId | null): boolean =>
  providers.length > 0 &&
  !providers.some((p) => p.configured && (p.id === 'siteorigin' ? chosen === 'siteorigin' : p.id !== 'local' || p.check?.ok !== false));

/** Only editor actions can use the installed model. Other features still need
 * their own providers. Wait for initial status before suggesting a restart. */
export function editorSetupIssue(unconnected: boolean, fixed: LocalStudent | null, active?: LocalStudent | null) {
  if (fixed) return active === undefined || active === fixed ? null : 'editor';
  return unconnected && !active ? 'provider' : null;
}

export const EDITOR_SETUP_NOTE = {
  editor: 'Start your selected Studio One model in App settings under Downloads.',
  provider: 'No AI provider is connected yet. Connect one in Settings and the AI can do this.'
};

/** What is left to do in Downloads before the offline editor can draft: download it, start it, or let it finish. */
export type PersonalizeSetup = 'download' | 'start' | 'progress';

/** The setup that would make the offline editor ready here, or null when none can be offered now. */
export function personalizeSetup(status: EditorModelStatus | null, offline: boolean): PersonalizeSetup | null {
  if (!status?.platform || status.unavailable || !status.models.length) return null;
  const { models } = status;
  if (models.some((m) => m.phase === 'downloading' || m.phase === 'verifying' || m.phase === 'loading')) return 'progress';
  if (models.some((m) => m.phase === 'installed' || (m.phase === 'error' && m.canReload))) return 'start';
  // What is left is downloaded, resumed, updated or repaired, each from the network.
  return status.downloads && !offline ? 'download' : null;
}
