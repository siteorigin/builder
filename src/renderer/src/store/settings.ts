/** Saving the app's settings, and the AI providers they set up. */
import type { AppSettings, ProviderStatus, SettingsPatch } from '@shared/api';
import { api } from './api';
import { setState, getState } from './instance';

let providersRequest = 0;

/**
 * Read the providers' status again (what is set up, and what the local server last showed). Only the latest
 * request's answer is kept, whichever part of the app asked; a failure leaves the status as it was.
 */
const settingsSavedListeners = new Set<() => void>();
/** Told after each settings change main saved to disk, which also saves anything it held in memory only. */
export function onSettingsSaved(listener: () => void): () => void {
  settingsSavedListeners.add(listener);
  return () => settingsSavedListeners.delete(listener);
}

/**
 * Save a settings change and show what main kept. While it is being saved the composer sends nothing, since the message
 * would name the provider and model from before it and main would refuse it as moved (#954). Main can take a change in
 * memory and then fail to write it to disk, so after a failure the settings are read back from main.
 */
export async function saveSettings(patch: SettingsPatch): Promise<AppSettings> {
  setState({
    settingsSaving: getState().settingsSaving + 1,
    ...(patch.ai?.enabled === false ? { aiTurnedOff: getState().aiTurnedOff + 1 } : {})
  });
  try {
    const settings = await api.app.setSettings(patch);
    setState({ settings });
    for (const saved of settingsSavedListeners) saved();
    return settings;
  } catch (e) {
    // Only the provider, model and local server are taken from it, which the composer names to main, whether AI
    // features are on, which main admits requests by (#3385), and automatic routing and its frontier model, which
    // decide whether a paid provider may be sent a request (#3866), and Git snapshots, by which main decides where the
    // next version is saved (#4218): those never show other than what main holds. The rest shows what is saved.
    const held = await api.app.getSettings().catch(() => null);
    const shown = getState().settings;
    if (held && shown)
      setState({
        settings: {
          ...shown,
          gitSnapshots: held.gitSnapshots,
          liveRelayUrl: held.liveRelayUrl,
          ai: {
            ...shown.ai,
            enabled: held.ai.enabled,
            provider: held.ai.provider,
            models: held.ai.models,
            routing: held.ai.routing,
            editorModel: held.ai.editorModel,
            editorPrecision: held.ai.editorPrecision,
            editorPerformance: held.ai.editorPerformance,
            editorMemoryTarget: held.ai.editorMemoryTarget,
            editorThinking: held.ai.editorThinking,
            frontier: held.ai.frontier,
            // Whether new images go to a model for their alt text (#4269) shows as main holds it too.
            autoAltText: held.ai.autoAltText ?? null,
            local: { ...shown.ai.local, baseURL: held.ai.local.baseURL }
          }
        }
      });
    throw e;
  } finally {
    setState({ settingsSaving: getState().settingsSaving - 1 });
    // Each change can change what Chat shows (the provider, the local server, its model or its last check).
    void refreshProviders();
  }
}

/** Providers' status as an answer just gave it: kept, and any older read still under way is dropped. */
export function setProviders(providers: ProviderStatus[]) {
  providersRequest++;
  setState({ providers });
}

export function refreshProviders(): Promise<void> {
  const id = ++providersRequest;
  return Promise.resolve()
    .then(() => api.ai.providers())
    .then(
      (providers) => {
        if (id === providersRequest) setState({ providers });
      },
      () => undefined
    );
}
