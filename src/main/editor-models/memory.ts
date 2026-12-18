import { totalmem } from 'node:os';
import type { EditorMemory } from '@shared/editor-models';
import type { LocalStudent } from '@shared/ai-students';

const GiB = 1024 ** 3;

/** Use allocatable memory rather than unused pages alone. Cached files can
 * take up most of an idle machine. Honour a lower process limit as well. */
export function editorMemory(): EditorMemory {
  const limit = process.constrainedMemory();
  const total = limit > 0 ? Math.min(totalmem(), limit) : totalmem();
  const available = process.availableMemory();
  return { total, available: Math.min(total, Math.max(0, available)) };
}

/** Conservative guidance for the current quantized downloads. Leave room for
 * the context, inference buffers, preview and other apps. Never change a user's
 * choice because another program just started or closed. */
export function recommendEditor({ total, available }: EditorMemory): LocalStudent | null {
  if (total >= 11 * GiB && available >= 4 * GiB) return 'local-2b';
  if (total >= 6 * GiB && available >= 2 * GiB) return 'local-0.8b';
  return null;
}

export function editorIdleDelay(memory: EditorMemory) {
  return memory.available < 2 * GiB ? 15_000 : 180_000;
}
