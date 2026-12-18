import type { EditorModelInfo, EditorModelStatus } from '@shared/editor-models';
import { localStudentName, type LocalStudent } from '@shared/ai-students';

/** What Welcome's Offline editor row says of the downloads: where they stand, what to do next, and the size that is about. */
export interface OfflineEditorNote {
  /** The size Settings opens at, when one needs something or has just changed. */
  target: LocalStudent | null;
  badge?: string;
  detail?: string;
}

const WORKING = ['downloading', 'verifying', 'loading'];

/** The size to speak of. Work in progress comes first, then whatever stopped, then the size that can edit now. */
function subject({ models, active, recommended }: EditorModelStatus, selected: LocalStudent | null) {
  const rank = (m: EditorModelInfo) => (m.target === selected ? 0 : m.target === recommended ? 1 : 2);
  const ordered = [...models].sort((a, b) => rank(a) - rank(b));
  const at = (...phases: string[]) => ordered.find((m) => phases.includes(m.phase));
  // The chosen size comes before the other when neither can edit. One that only waits to be started hides no problem.
  const stopped = active ? undefined : ordered.find((m) => m.target === selected && ['error', 'paused', 'update'].includes(m.phase));
  return (
    at(...WORKING) ??
    stopped ??
    at('error') ??
    at('paused') ??
    // Another size on disk beside the active one is a choice, not a task: the row still says Ready.
    at('installed') ??
    ordered.find((m) => m.target === active) ??
    at('update')
  );
}

/**
 * Says whether the author can edit offline, or which step is left (#6979). Every step names the button Settings shows
 * for that size (EditorModels). Read from the status alone, so a refresh or a restart says the same thing again.
 */
export function offlineEditorNote(status: EditorModelStatus, selected: LocalStudent | null, canDownload: boolean): OfflineEditorNote {
  const info = subject(status, selected);
  if (!info) return { target: null };
  const { target, phase } = info;
  const name = localStudentName(target);
  const active = status.active && localStudentName(status.active);
  if (target === status.active) return { target: null, badge: 'Ready', detail: `${name} can edit offline.` };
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
      return note('Downloaded', `To edit offline with ${name}, choose ${target === selected ? 'Start' : 'Use for new chats'} in Settings.`);
    case 'paused':
      return note('Paused', `The ${name} download is paused.${next('Resume')}`);
    case 'error':
      return info.canReload
        ? note('Not started', `${name} could not start. Choose ${target === selected ? 'Reload' : 'Use for new chats'} in Settings.`)
        : note('Failed', `${name} needs a repair.${next('Repair')}`);
    case 'update':
      return note('Update', `${name} needs an update.${next('Update')}`);
    default:
      return { target: null };
  }
}
