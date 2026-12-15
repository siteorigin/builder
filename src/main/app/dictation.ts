/**
 * Dictation (#4535): made the first time it is used, with the microphone's own permission.
 */
import { systemPreferences, app, net, utilityProcess, shell } from 'electron';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { availableParallelism } from 'node:os';
import { mkdir } from 'node:fs/promises';
import { loadSettings } from '../settings';
import { type Dictation, createDictation } from '../dictation/dictation';
import type { MicrophoneAccess } from '@shared/dictation';
import { automated } from './launch';
import { controller } from './services';

/** What the system says about this app using the microphone: macOS and Windows keep an answer, Linux none. */
function microphoneAccess(): MicrophoneAccess {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return 'unknown';
  try {
    return systemPreferences.getMediaAccessStatus('microphone') as MicrophoneAccess;
  } catch {
    return 'unknown';
  }
}

/**
 * On-device dictation (#4535), made when first asked for: its models in the app's data folder, downloaded through
 * Chromium's network stack (the system's proxy settings), and its engine in a utility process that gets nothing of
 * the app's environment but what a process needs to start. An automated launch never asks the system about the
 * microphone: a question would show a prompt.
 */
export let dictationService: Dictation | null = null;
export function dictation(): Dictation {
  return (dictationService ??= createDictation({
    root: join(app.getPath('userData'), 'dictation-models'),
    fetch: (url, init) => net.fetch(url, { headers: init.headers, signal: init.signal }),
    spawn: () => {
      const env: Record<string, string> = {};
      for (const k of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k]!;
      return utilityProcess.fork(join(dirname(fileURLToPath(import.meta.url)), 'dictation-worker.js'), [], {
        serviceName: 'SiteOrigin dictation',
        env
      });
    },
    // Whisper decodes on up to four cores, leaving one for the editor.
    threads: Math.max(1, Math.min(4, availableParallelism() - 1)),
    settings: async () => (await loadSettings()).settings.dictation,
    microphone: {
      status: microphoneAccess,
      ask: async () => process.platform === 'darwin' && !automated && systemPreferences.askForMediaAccess('microphone')
    },
    reveal: (path) => void mkdir(path, { recursive: true }).then(() => shell.openPath(path)),
    send: (channel, change) => controller.send(channel, change),
    sendEvent: (event) => controller.send('dictation:event', event)
  }));
}

/** The system's microphone privacy settings, where the app's access is allowed again (macOS and Windows). */
export const MICROPHONE_SETTINGS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  win32: 'ms-settings:privacy-microphone'
};
