/**
 * The main process's entry. It turns on Node's compile cache, then loads the app (index.ts), so a launch reads the
 * compiled code the last launch kept instead of parsing the whole main script again: about 55 ms of every start before
 * the window could be made.
 *
 * Node keeps one entry per module, and uses it only while the module's text hashes to the text it was compiled from, so a
 * changed script is compiled afresh. Each build keeps its entries in a folder of its own in the profile's `Code Cache`
 * folder, beside Chromium's own, so they go when that is cleared, and the app removes other builds' folders once it has
 * started (code-cache.ts). An AppImage keeps none: Linux mounts it somewhere new each launch. A cache that can't be made
 * is never a failure: the app then loads as it would without one.
 *
 * Electron holds back `ready` until this module, its awaited import included, has run, so everything the app does
 * before `ready` still comes first.
 */
import { enableCompileCache } from 'node:module';
import { app } from 'electron';
import { keepsMainCode, mainCodeBuild, mainCodeCacheDir } from './code-cache';
// Listens for macOS's siteorigin:// links from the start, before index.ts has loaded (#4578).
import './early-links';

if (keepsMainCode(process.env)) {
  try {
    // Tests and side-by-side development set the profile folder (app/early.ts): the cache goes in that one.
    enableCompileCache(mainCodeCacheDir(process.env.SITEORIGIN_USER_DATA || app.getPath('userData'), mainCodeBuild(app.getVersion())));
  } catch {
    // Loaded without one.
  }
}

// The trace writer itself is in the import being measured. Leave its start for index.ts to put on the same clock.
if (process.env.SITEORIGIN_PERF_FILE) performance.mark('launch.mainImport');
await import('./index');
