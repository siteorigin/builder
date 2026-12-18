import type { LocalStudent } from '@shared/ai-students';
import type { EditorModelInfo, EditorModelStatus, EditorPrecision } from '@shared/editor-models';

export const PRECISION = { q4: '4-bit', q5: '5-bit', q6: '6-bit', q8: '8-bit' } satisfies Record<EditorPrecision, string>;

export function inProgress(m: EditorModelInfo) {
  return m.phase === 'verifying' || m.phase === 'loading' || m.phase === 'downloading';
}

/** The same download should be first in Settings and in a chat's recovery instructions.
 * Keep an explicit choice while it exists. If it was removed, show a usable local copy
 * before offering a new download. Nothing here changes the user's selection. */
export function editorProfile(
  status: EditorModelStatus,
  target: LocalStudent,
  selected: LocalStudent | null | undefined,
  precision: EditorPrecision
) {
  const rows = status.models.filter((m) => m.target === target);
  const find = (p: EditorPrecision | null) => rows.find((m) => m.precision === p);
  const chosen = target === selected ? find(precision) : undefined;
  const suggested = find(target === status.recommended ? status.recommendedPrecision : 'q6') ?? find('q6');
  return (
    (target === status.active && find(status.activePrecision)) ||
    rows.find(inProgress) ||
    (chosen && chosen.phase !== 'available' && chosen) ||
    (suggested && suggested.phase === 'installed' && suggested) ||
    rows.find((m) => m.phase === 'installed' || m.canReload) ||
    rows.find((m) => m.phase !== 'available') ||
    chosen ||
    suggested ||
    rows[0]
  );
}
