/**
 * A folder the system hands to the app (#4563): named when it is started (`SiteOrigin Studio ~/Sites/cafe` on Windows
 * and Linux, or the app started again with one while it runs), or dropped on its Dock icon on macOS (`open-file`,
 * early-links.ts). Each is opened by the screen on show as a folder dropped on its window is: a project opens, a
 * website starts a new project, and a folder of them offers them to choose from.
 *
 * Only a folder named on its own is taken: Chromium's and Electron's switches (`--inspect`, `--no-sandbox`), the app's
 * own folder when Electron runs it in development (`electron .`), and a `siteorigin:` link (deep-links.ts) are never
 * one, nor is anything that is not a folder there now. No electron import: the caller passes what the launch was.
 */
import { statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

export interface LaunchArgs {
  /** The launch's arguments, the program first (process.argv, or a second instance's). */
  argv: readonly string[];
  /** Electron runs an app folder it was given (`electron .`): the first argument after its switches is that folder. */
  defaultApp: boolean;
  /** The folder the launch was made from, which a relative path is in. */
  cwd: string;
}

const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The folder the launch names for the app to open, by its full path; null when it names none, or more than one. */
export function folderInArgs({ argv, defaultApp, cwd }: LaunchArgs): string | null {
  const named: string[] = [];
  let appSkipped = !defaultApp;
  let switches = true;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    // Electron can preload a module before the app path. Counting the module
    // as the application would open the checkout itself on startup.
    if (switches && !appSkipped && (a === '-r' || a === '--require')) {
      i++;
      continue;
    }
    // `--` ends the switches: what follows is named as it is, a folder whose name starts with a dash too.
    if (switches && a === '--') {
      switches = false;
      continue;
    }
    if (switches && a.startsWith('-')) continue;
    if (!appSkipped) {
      appSkipped = true;
      continue;
    }
    if (!a || /^siteorigin:/i.test(a)) continue;
    named.push(a);
  }
  const folders = named.map((a) => (isAbsolute(a) ? a : resolve(cwd, a))).filter(isFolder);
  return folders.length === 1 ? folders[0] : null;
}
