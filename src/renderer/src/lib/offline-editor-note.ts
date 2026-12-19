import { PRECISION, inProgress } from './editor-profile';
import type { EditorModelInfo, EditorModelStatus, EditorPrecision } from '@shared/editor-models';
import { localStudentName, type LocalStudent } from '@shared/ai-students';

/** What Welcome's Offline editor row says of the downloads: where they stand, what to do next, and the size that is about. */
export interface OfflineEditorNote {
  /** The size Settings opens at, when one needs something or has just changed. */
  target: LocalStudent | null;
  badge?: string;
  detail?: string;
}

/** The size to speak of. Work in progress comes first, then whatever stopped, then the size that can edit now. */
function subject(
  { models, active, activePrecision, recommended }: EditorModelStatus,
  selected: LocalStudent | null,
  selectedPrecision: EditorPrecision
) {
  const rank = (m: EditorModelInfo) =>
    m.target === selected ? (m.precision === selectedPrecision ? 0 : 1) : m.target === recommended ? 2 : 3;
  const ordered = [...models].sort((a, b) => rank(a) - rank(b));
  const at = (...phases: string[]) => ordered.find((m) => phases.includes(m.phase));
  // The chosen size comes before the other when neither can edit. One that only waits to be started hides no problem.
  const stopped = active
    ? undefined
    : ordered.find((m) => m.target === selected && m.precision === selectedPrecision && ['error', 'paused', 'update'].includes(m.phase));
  return (
    ordered.find(inProgress) ??
    stopped ??
    at('error') ??
    at('paused') ??
    // Another size on disk beside the active one is a choice, not a task: the row still says Ready.
    ordered.find((m) => m.target !== active && m.phase === 'installed') ??
    ordered.find((m) => m.target === active && m.precision === activePrecision) ??
    at('update')
  );
}

/**
 * Says whether the author can edit offline, or which step is left (#6979). Every step names the button Settings shows
 * for that size (EditorModels). Read from the status alone, so a refresh or a restart says the same thing again.
 */
export function offlineEditorNote(
  status: EditorModelStatus,
  selected: LocalStudent | null,
  canDownload: boolean,
  selectedPrecision: EditorPrecision = 'q6'
): OfflineEditorNote {
  const info = subject(status, selected, selectedPrecision);
  if (!info) return { target: null };
  const { target, phase } = info;
  const selectedCopy = target === selected && info.precision === selectedPrecision;
  const besideActive = target === status.active && !!status.activePrecision && info.precision !== status.activePrecision;
  const name = localStudentName(target) + (besideActive ? ' (' + PRECISION[info.precision] + ')' : '');
  const active =
    status.active &&
    localStudentName(status.active) + (besideActive && status.activePrecision ? ' (' + PRECISION[status.activePrecision] + ')' : '');
  if (target === status.active && !besideActive) return { target: null, badge: 'Ready', detail: `${name} can edit offline.` };
  if (phase === 'installed' && active) return { target, badge: 'Ready', detail: `${active} can edit offline. ${name} is downloaded too.` };
  const other = status.models.find((m) => m.target !== target && m.phase === 'installed');
  const beside = active ? ` ${active} is ready.` : other ? ` ${localStudentName(other.target)} is downloaded.` : '';
  const note = (badge: string, detail: string): OfflineEditorNote => ({ target, badge, detail: detail + beside });
  // Without a connection or preview access the button is there but off, and Settings says why.
  const next = (verb: string) => (canDownload ? ` Choose ${verb} in Settings.` : '');
  switch (phase) {
    case 'downloading':
      return note(Math.floor((100 * info.received) / info.bytes) + '%', `Downloading ${name}.`);
    case 'verifying':
      return note('Checking', `Checking the files of ${name}.`);
    case 'loading':
      return note('Starting', `${name} is starting.`);
    case 'installed':
      return note('Downloaded', `To edit offline with ${name}, choose ${selectedCopy ? 'Start' : 'Use for new chats'} in Settings.`);
    case 'paused':
      return note('Paused', `The ${name} download is paused.${next('Resume')}`);
    case 'error':
      return info.canReload
        ? note('Not started', `${name} could not start. Choose ${selectedCopy ? 'Reload' : 'Use for new chats'} in Settings.`)
        : note('Failed', `${name} needs a repair.${next('Repair')}`);
    case 'update':
      return note('Update', `${name} needs an update.${next('Update')}`);
    default:
      return { target: null };
  }
}
