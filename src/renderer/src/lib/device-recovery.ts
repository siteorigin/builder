import { editorProfile, inProgress } from './editor-profile';
import type { EditorModelStatus, EditorPrecision } from '@shared/editor-models';
import { localStudentName, type LocalStudent } from '@shared/ai-students';

/** Why a chat kept on one of Studio's offline models can't use it now, and what brings that size back (#6980). */
export interface DeviceRecovery {
  target: LocalStudent;
  /** Studio is already downloading, checking or starting it: there is nothing to do but wait. */
  busy: boolean;
  text: string;
  /** The way to Settings: at this size's own row when it can be recovered there, else at the models in general. */
  action: { label: string; at?: LocalStudent } | null;
}

const MANAGE = 'Manage offline models';

/**
 * `selected` is the size Settings starts (`ai.editorModel`). Only that one starts by itself once its files are here:
 * another needs Use for new chats, which is the author's to press. `status` is null until main answers, and always for
 * a guest, whose own installations say nothing about the host's.
 */
export function deviceRecovery(
  target: LocalStudent,
  status: EditorModelStatus | null,
  selected: LocalStudent | null,
  offline: boolean,
  selectedPrecision: EditorPrecision = 'q6'
): DeviceRecovery {
  const name = localStudentName(target);
  const say = (text: string, label?: string): DeviceRecovery => ({
    target,
    busy: false,
    text,
    action: label ? { label, at: target } : null
  });
  const wait = (text: string): DeviceRecovery => ({ target, busy: true, text, action: { label: 'View progress', at: target } });
  if (!status) return say(`${name} isn’t available right now.`);
  if (!status.platform) return say(`${name} can’t run on this computer. Choose another model to continue this chat.`);
  const info = editorProfile(status, target, selected, selectedPrecision);
  if (!info) return say(`${name} isn’t available right now.`);

  const starts = selected === target && selectedPrecision === info.precision;
  const then = starts ? '' : ' When it finishes, choose Use for new chats in Settings to start it.';
  switch (info.phase) {
    case 'downloading':
      return wait(`Downloading ${name}…${then}`);
    case 'verifying':
      return wait(`Checking the download of ${name}…${then}`);
    // Ready is told just before the model is attached.
    case 'loading':
    case 'ready':
      return wait(`Starting ${name}… You can continue this chat when it’s ready.`);
    default:
      break;
  }
  // Settings works on one size at a time, so this one's buttons wait for the other. It can be watched or paused there.
  const ahead = status.models.find((m) => m.target !== target && inProgress(m));
  if (ahead)
    return say(
      `${name} isn’t ready, and Settings is still setting up ${localStudentName(ahead.target)}. Once that finishes, come back to ${name}.`,
      MANAGE
    );
  if (info.phase === 'installed' || info.canReload) {
    if (!starts) return say(`${name} is downloaded but not in use. Choose Use for new chats in Settings to start it.`, `Set up ${name}`);
    return info.canReload
      ? say(`${name} could not start. Reload it to continue this chat.`, `Reload ${name}`)
      : say(`${name} is downloaded but not running. Start it to continue this chat.`, `Start ${name}`);
  }
  // Everything below needs the network. Another size already here can still be put to use in Settings.
  if (!status.downloads || offline) {
    const other = status.models.some((m) => m.target !== target && (m.phase === 'installed' || m.phase === 'ready' || m.canReload));
    return {
      ...say(
        status.downloads
          ? `${name} needs a download. Connect to the internet to get it, or choose another model.`
          : `${name} needs a download, which requires preview access. Choose another model to continue this chat.`
      ),
      action: other ? { label: MANAGE } : null
    };
  }
  switch (info.phase) {
    case 'paused':
      return say(`The download of ${name} is paused. Resume it to continue this chat.${then}`, `Resume ${name}`);
    case 'update':
      return say(`${name} needs an update to work with this version of Studio.${then}`, `Update ${name}`);
    case 'error':
      // Damaged files, a full disk or a download the server refuses: main says which, and what to do.
      return say(`${name} isn’t ready. ${info.error ?? 'Its download needs a repair.'}`, MANAGE);
    default:
      return say(`${name} isn’t on this computer. Download it to continue this chat.${then}`, `Download ${name}`);
  }
}
