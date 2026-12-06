import { api } from '../../store';
import { shortcutLabel } from '../../lib/shortcut-keys';

/** Shortcuts as this platform writes them: ⌘ and Meta on macOS, Ctrl and Control elsewhere. */
export const isMac = api.platform === 'darwin';
export const keys = (k: string) => shortcutLabel(k, api.platform);
export const ariaKeys = (k: string) => (isMac ? k : k.replace('Meta', 'Control'));
