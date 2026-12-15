/**
 * The one running instance, and what it writes down: the log, the crash log and the developer's trace.
 */
import { app } from 'electron';
import { join } from 'node:path';
import { folderInArgs } from '../folder-handoff';
import { buildVersion } from '../build-info';
import { createMainLog, captureMainErrors } from '../main-log';
import { startTrace, trace } from '../trace';
import { setSlowStartLog } from '../runtime/manager';
import { BUILD, automated, headless, DEV_URL } from './launch';
import { controller } from './services';

// One app instance at a time: a second one would race this one's settings, recents and project locks.
// Launching the app again focuses the existing window instead.
// The folder this launch names (#4563) goes to the instance already running with it, as Chromium may change the
// arguments on their way there.
export const launchFolder = folderInArgs({ argv: process.argv, defaultApp: process.defaultApp === true, cwd: process.cwd() });
export const onlyInstance = app.requestSingleInstanceLock({ folder: launchFolder });
if (!onlyInstance) app.exit(0);
// The errors and warnings the main process meets are kept in a log on this computer, for a person to attach to a
// report (main-log.ts). An automated run logs only into the profile it was given, never a person's own.
export const launchLine = () => `${app.name} ${buildVersion(app.getVersion(), BUILD)} on ${process.platform} ${process.arch}`;
export const mainLog = createMainLog({ file: join(app.getPath('userData'), 'logs', 'main.log'), header: launchLine });
/** The editor window's crashes, hangs and failed loads, and the app's other processes that ended (window-health.ts). */
export const crashLog = createMainLog({
  file: join(app.getPath('userData'), 'logs', 'crashes.log'),
  maxBytes: 256 * 1024,
  header: launchLine
});
export const logging = !automated || !!process.env.SITEORIGIN_USER_DATA;
/** Where the developer's traces of the last few launches are (trace.ts), beside the log. */
const TRACE_DIR = join(app.getPath('userData'), 'logs');
/**
 * Trace this launch from now: in a build run from the source, or with Developer mode on (offersDeveloperItems). Turned
 * on again later in the launch, it carries on after what it wrote before.
 */
let traceBegun = false;
export function beginTrace() {
  // A second instance, on its way out, starts none: it would push an earlier launch's trace out (trace.ts).
  if (!onlyInstance) return;
  startTrace(TRACE_DIR, { resumed: traceBegun });
  if (!traceBegun)
    trace('app', launchLine(), headless ? '(headless)' : '(window shown)', DEV_URL ? `editor from ${DEV_URL}` : 'editor from the build');
  traceBegun = true;
}
if (logging) {
  captureMainErrors(mainLog, { console, process });
  mainLog.write('start', launchLine());
  controller.webServerLog = (entry) => mainLog.write('web-server', entry);
  // A preview start that worked but took its time, with how long each step took (#3416).
  setSlowStartLog((line) => mainLog.write('preview', line));
  // A build run from the source traces from here; a packaged one once its settings say Developer mode is on.
  if (!app.isPackaged) beginTrace();
}
