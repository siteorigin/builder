/**
 * How this launch runs, settled before Electron is ready: whether it is automated or headless, its Chromium switches, its
 * credentials' protection, the editor's address, and the build it is.
 */
import { app, safeStorage, dialog, shell, protocol } from 'electron';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { perf } from '../perf';
import type { BuildStamp } from '../build-info';
import { MOCK_KEYCHAIN, useCredentialKeys, osCredentialKeys } from '../credential-protection';
import { launchMode, desktopForLaunch, headlessSwitches } from '../headless-desktop';
import { setEditorHandOff } from '../external-editor';
import { installAiJournal } from '../ai-journal';
import { createEditorCodeCache } from '../code-cache';
import { devServerUrl, editorAddress } from '../editor-address';

// First: the folders this launch keeps its files in are set before any is asked for.
import './early';

export const here = dirname(fileURLToPath(import.meta.url));

// Never touch the macOS keychain (Chromium would otherwise use it for its own encrypted storage). Saved credentials are
// encrypted with it only once the author turns that on in App settings, and never in an automated launch (#3200).
app.commandLine.appendSwitch(MOCK_KEYCHAIN);
// The packaged macOS app declares no Bluetooth use (electron-builder.yml), and macOS ends a process that reaches for
// Bluetooth without declaring it. Web Bluetooth gets to the hardware without a permission request, so it is off.
if (process.platform === 'darwin') app.commandLine.appendSwitch('disable-blink-features', 'WebBluetooth');

// Automated runs never put a window on screen or take focus. Playwright's Electron loader defines
// __playwright_run before this module loads; SITEORIGIN_HEADLESS=1 forces it for other drivers, and
// SITEORIGIN_HEADED=1 shows the window when debugging a test.
export const { headless, automated } = launchMode(process.env, globalThis);
// Nor do they ever reach the operating system's keys (credential-protection.ts).
useCredentialKeys(
  automated
    ? null
    : osCredentialKeys({ safeStorage, commandLine: app.commandLine, platform: process.platform, ready: () => app.whenReady() })
);
// Nor do they show a native dialog, open a link or open Finder: the test answers every chooser and sees every hand-off
// to the desktop (headless-desktop.ts), headed or not. A normal launch keeps Electron's own.
export const desktop = desktopForLaunch(process.env, globalThis, { dialog, shell });
// Nor do they start the developer's code editor: that hand-off is recorded too (external-editor.ts).
if (desktop) setEditorHandOff(desktop.codeEditor);
// And they keep every assistant event in order, for a test to follow each run by its own IDs (ai-journal.ts).
export const aiJournal = automated ? installAiJournal(globalThis) : null;
if (headless) {
  // A hidden window must keep painting, running timers and animation frames at full speed (headless-desktop.ts).
  for (const name of headlessSwitches(process.platform)) app.commandLine.appendSwitch(name);
  // No Dock icon, no menu bar takeover, no focus stealing.
  if (process.platform === 'darwin') app.setActivationPolicy('accessory');
}

// Chromium keeps the editor's compiled script in the profile (codeCache), so a launch after the first two reuses it
// instead of compiling the whole script again.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }
]);

/** The editor's own origin: the dev server only in unpackaged builds, otherwise app://editor. */
export const DEV_URL = devServerUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL);

export function isEditorUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === 'app:' && u.host === 'editor') return true;
    return !!DEV_URL && u.origin === new URL(DEV_URL).origin;
  } catch {
    return false;
  }
}

/** The editor's address: the dev server in development, otherwise the packaged editor. */
export const editorUrl = () => editorAddress(DEV_URL);

/** The commit and time this build was made from, as electron.vite.config.ts stamped them (none when run unbundled). */
export const BUILD: BuildStamp = {
  commit: typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : null,
  builtAt: typeof __BUILD_DATE__ === 'string' ? __BUILD_DATE__ : null
};
/** Whether this build's editor code is in Chromium's code cache, which decides how the editor window keeps it. */
export const editorCodeCache = createEditorCodeCache(
  () => app.getPath('userData'),
  `${app.getVersion()} ${BUILD.commit ?? 'unbundled'} ${BUILD.builtAt ?? ''}`
);
// A trace names the build it timed, so a result always says which tree it measured.
if (perf.on) perf.mark('launch.build', { commit: BUILD.commit, builtAt: BUILD.builtAt, version: app.getVersion() });
