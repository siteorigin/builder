/** A single editor send can use the question-only Astra transport with the author's saved OpenAI key. */
import type { DeviceAdviser, OpenedAdapter } from '@agent/orchestrator-shared';
import type { ProviderStatus } from '@shared/api';
import { ASTRA } from '@shared/frontier-endpoint';
import { TeacherLimits } from '@shared/teacher-limits';
import type { DeviceModels } from './on-device';

export async function bindDeviceAdviser(
  device: OpenedAdapter,
  deps: {
    editor: Pick<DeviceModels, 'ownsChatAdapter' | 'target'>;
    allowed(): boolean;
    readKey(): Promise<{ key: string; source: ProviderStatus['source'] } | null>;
    fetch?: typeof fetch;
  }
): Promise<DeviceAdviser | null> {
  // The bundled finder can have the same model ID. Bind to the actual installed editor adapter.
  const current = () =>
    deps.allowed() &&
    device.provider === 'local' &&
    !!device.onDevice &&
    device.onDevice === deps.editor.target &&
    deps.editor.ownsChatAdapter(device.adapter);
  const saved = async () => {
    if (!current()) return null;
    const key = await deps.readKey().catch(() => null);
    return current() && key?.source === 'stored' ? key.key : null;
  };
  const key = await saved();
  if (!key) return null;
  const available = async () => (await saved()) === key;
  return {
    available,
    async open(signal) {
      const { openAstraConsultant } = await import('@agent/openai');
      // After the SDK has prepared the request, recheck the editor, key and connectivity before sending.
      const guarded: typeof fetch = async (input, init) => {
        if (!(await available()) || signal.aborted) throw new Error('Design advice is unavailable.');
        return (deps.fetch ?? fetch)(input, init);
      };
      // Reuse the strict one-shot transport. Its billing stop is private to this question.
      return { adapter: openAstraConsultant(key, new TeacherLimits(), guarded), provider: ASTRA.host, model: ASTRA.model };
    }
  };
}
