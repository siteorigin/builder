/**
 * The app's one controller, and what the app holds for as long as it runs: its clipboards, pictures on their way in, Studio
 * Help and the drafts kept from a crash.
 */
import { clipboard, app } from 'electron';
import { join } from 'node:path';
import { Controller } from '../controller';
import { runThreadTask, spawnTaskThread } from '../thread-client';
import { createHelpRequests } from '../help/requests';
import { helpResourceDir } from '../help/resources';
import { createHelpService } from '../help/service';
import { KeptDraftStore } from '../kept-drafts';
import { PastedImages } from '../pasted-images';
import { StockPhotos } from '../stock-photos';
import { installHostingTestHook } from '../hosting/test-hook';
import { createNetlifyAdapter } from '../hosting/netlify';
import { createCloudflareAdapter } from '../hosting/cloudflare';
import { threadModuleScanner } from '../hosting/netlify-build';
import { AppClipboard } from '../app-clipboard';
import { readWebflowClipboard } from '../webflow-clipboard';
import { win } from './state';
import { automated } from './launch';

export const controller = new Controller(() => win);
// A full site's server code is read for what it loads on the task threads, never on this event loop (#4287), and so
// are Cloudflare's asset keys, and a Worker's modules and source maps (#4286).
controller.hostingProviders = {
  ...controller.hostingProviders,
  netlify: createNetlifyAdapter({ scanModule: threadModuleScanner(runThreadTask) }),
  cloudflare: createCloudflareAdapter({ threads: runThreadTask })
};
/** The editor's Copy, held for the life of the app (#3467), each with the Webflow copy it was made after (#5387). */
export const appClipboard = new AppClipboard(() => readWebflowClipboard(clipboard).then((c) => c.stamp));
/** Images pasted into the AI composer, written as files for the importer while it reads them (#1410). */
export const pastedImages = new PastedImages();
/** The stock photo search (#5205): what it found, and the credits of photos downloaded and not yet imported. */
export const stockPhotos = new StockPhotos();
/**
 * Studio Help (#5805): the one service everything that lists, reads or searches Help asks, the editor and the assistant
 * alike, over the Help installed with the app. Making it reads and starts nothing.
 */
export const help = createHelpService({
  resources: { dir: helpResourceDir(app.getAppPath()), appVersion: app.getVersion() },
  spawn: spawnTaskThread
});
export const helpRequests = createHelpRequests(help);
/** Text typed in the editor and not yet in its project, kept in the app's data folder so a crash loses none of it (#3839). */
export const keptDrafts = new KeptDraftStore(join(app.getPath('userData'), 'kept-drafts'));
controller.keptDrafts = keptDrafts;
// And may stand a test's own adapter in for a hosting provider, which a publish otherwise calls (hosting/test-hook.ts).
if (automated) installHostingTestHook(globalThis, controller.hostingProviders, controller.hostingSmoke, controller.hostingDns);
