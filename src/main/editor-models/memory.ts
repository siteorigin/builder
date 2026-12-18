import { totalmem } from 'node:os';
import type { EditorMemory, EditorModelPlatform, EditorBuffers, EditorPerformance, EditorMemoryTarget } from '@shared/editor-models';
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
  if (total >= 24 * GiB && available >= 8 * GiB) return 'local-4b';
  if (total >= 11 * GiB && available >= 4 * GiB) return 'local-2b';
  if (total >= 6 * GiB && available >= 2 * GiB) return 'local-0.8b';
  return null;
}

/** A buffer setting never shortens the context window or switches weights. */
export function editorBuffers(
  choice: EditorPerformance,
  memory: EditorMemory,
  target: EditorMemoryTarget = 0,
  balancedBytes = 0
): EditorBuffers {
  if (choice !== 'auto') return choice;
  return memory.available < 4 * GiB || memory.total < 11 * GiB || (target > 0 && balancedBytes > target * GiB) ? 'compact' : 'balanced';
}

const headroom = {
  'local-0.8b': { mlx: [1.25, 1.5, 2.75], gguf: [1, 1.25, 1.75] },
  'local-2b': { mlx: [1.5, 1.75, 3], gguf: [1.25, 1.5, 2] },
  'local-4b': { mlx: [2, 2.5, 4], gguf: [2, 2.25, 3] }
} as const;

/** A planning estimate for weights plus the cache and prompt buffers. Round up
 * to a quarter GiB. GPU allocations can be on a separate device. */
export function editorWorkingMemory(platform: EditorModelPlatform, target: LocalStudent, bytes: number, buffers: EditorBuffers) {
  const costs = headroom[target][platform === 'darwin-arm64' ? 'mlx' : 'gguf'];
  const extra = costs[buffers === 'compact' ? 0 : buffers === 'balanced' ? 1 : 2];
  return (Math.ceil((bytes / GiB + extra) * 4) * GiB) / 4;
}

export function editorIdleDelay(memory: EditorMemory, buffers: EditorBuffers = 'balanced') {
  if (memory.available < 2 * GiB) return 15_000;
  return buffers === 'compact' ? 60_000 : 180_000;
}
