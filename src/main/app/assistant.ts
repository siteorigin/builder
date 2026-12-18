/**
 * The open project's assistant: what its runs may reach, its compile workers, and what a project opening or closing does to it.
 */
import { utilityProcess, net } from 'electron';
import { join } from 'node:path';
import { availableParallelism } from 'node:os';
import { perf } from '../perf';
import type { ChatContext } from '@shared/api';
import { previewCtx, PREVIEW_NODE_ID } from '@shared/component-preview';
import { localEndpoint, loadSettings } from '../settings';
import { localServerKey } from '@shared/local';
import type { RunHost, RunDelegation } from '@agent/orchestrator';
import { projectChat } from '../project-chat';
import { createWebPageHost } from '../web-page/host';
import { threadParser } from '../web-page/parse';
import { liveHostAi } from '../live/host-ai';
import { CompileCache, compileProject } from '../compile';
import { createCompilePool } from '../compile-client';
import { runThreadTask } from '../thread-client';
import { useCompileWorkers } from '../codecheck-offload';
import { describeTarget, SETTINGS_CHANGED } from '../image-describer';
import { codeIntelClient } from '../code-intel/process';
import { variationRunHost } from '../variation-host';
import { DraftSession } from '../project/isolated-draft';
import { stateToDocs } from '../project/documents';
import { INSPECT_COMPONENT_BUDGET_MS } from '../component-inspection-batch';
import { createResponsiveChecks } from '../responsive-check';
import { previewedEntry } from '@shared/inspect-target';
import type { Diagnostic } from '@pipeline/validate';
import { win } from './state';
import { here, automated, aiJournal } from './launch';
import { controller, help } from './services';
import { editorLocale } from './language';
import { readOnlyReason } from './read-only';
import { learning, teacherRecipient } from './recording';
import { motionChecker, layoutInspector, websiteInspector, componentInspector } from './inspection';
import { inspectLayout, RUN_PROJECT_GONE, controlPreview, previewComponents } from './preview-requests';
import {
  disclosedTries,
  imageDescriber,
  autoAlt,
  markedAdapter,
  orchestratorDeps,
  routeOptions,
  teacherConsultant,
  deviceAdviser,
  defaultRecipient,
  describerDestinationNow,
  fixAbort,
  startupChat,
  testAborts,
  aiFeaturesOff,
  AI_OFF,
  AI_TURNS_SPENT
} from './providers';

/**
 * Build checks compile in utility processes, a few at once and never on the main process, which keeps answering the
 * editor meanwhile. The workers are only the editor's own code compiling generated files: they get no secrets (the map
 * is never empty, because Electron passes the whole environment on when it is).
 */
export const compileWorkers = createCompilePool(
  () => {
    const env: Record<string, string> = { SITEORIGIN_COMPILE_WORKER: '1' };
    for (const k of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k]!;
    return utilityProcess.fork(join(here, 'compile-worker.js'), [], { serviceName: 'SiteOrigin build check', env });
  },
  // One core is the main process's.
  { size: Math.max(1, Math.min(4, availableParallelism() - 1)) }
);
// The checks of authored code, and the compiles of the designs a change brings, run in the same workers (#4280).
useCompileWorkers(compileWorkers);

/** Each open project's build-check outcomes, kept while its session lives, so unchanged files are not compiled again. */
const compileCaches = new WeakMap<object, CompileCache>();
const compileCacheFor = (session: object): CompileCache => {
  let cache = compileCaches.get(session);
  if (!cache) compileCaches.set(session, (cache = new CompileCache()));
  return cache;
};

// The code workspace's code intelligence (#4627): a TypeScript language service in a utility process, started with the
// first question.
controller.codeIntelClient = codeIntelClient;

/**
 * The code workspace's Svelte check compiles in the same workers (#1483), from the same cache as the AI's checks: a file
 * whose source has not changed since it was last compiled is not compiled again, so the check takes the workers only
 * for what changed.
 */
controller.compileSvelte = async (files) => {
  const session = controller.session;
  const cache = session ? compileCacheFor(session) : null;
  const known = files.map(([path, source]) => cache?.get(path, source));
  const misses = files.filter((_, i) => known[i] === undefined);
  const batch = misses.length ? await compileWorkers.compile(misses) : { outcomes: [], runs: 0 };
  let next = 0;
  const outcomes = files.map(([path, source], i) => {
    if (known[i] !== undefined) return known[i];
    const outcome = batch.outcomes[next++];
    if (outcome !== undefined && controller.session === session) cache?.set(path, source, outcome);
    return outcome;
  });
  // The check reads every Svelte file there is: what it did not read (a file renamed or deleted since) is forgotten.
  if (controller.session === session) cache?.keepOnly(new Set(files.map(([path]) => path)));
  return { outcomes, runs: batch.runs };
};

/** The web pages and sitemaps the assistant fetches are read on the task threads, never the main process (#4290). */
const webPageParser = threadParser(runThreadTask);

/**
 * Project health's responsive layout check (#5307): a page of the project open, measured at phone, tablet and desktop
 * widths in the layout inspection's windows, only when the author asks.
 */
export const responsiveChecks = createResponsiveChecks({
  opening: () => (controller.session && !controller.isClosing ? controller.openingKey : null),
  hasPage: (pageId) => {
    const state = controller.session?.state;
    return !!state && (Object.hasOwn(state.pages, pageId) || !!previewedEntry(state, pageId));
  },
  inspect: (pageId, width, live, signal) => inspectLayout(pageId, width, {}, live, signal)
});

/**
 * The live canvas as the host a run admitted in `session` works on (#5167): that project, compiled and checked as it is
 * now, with the editor's own preview, which shows it only while it is the project open. A step that reaches the
 * preview after that finds nothing to measure, never another project's pages.
 */
function liveRunHost(session: NonNullable<typeof controller.session>): RunHost {
  // This opening of the project: the editor applies a request for the run's preview only while it still shows it.
  const opening = controller.openingKey ?? '';
  const live = () => controller.session === session && controller.openingKey === opening;
  return {
    session,
    compileAll: async (): Promise<Diagnostic[]> => {
      const end = perf.span('ai.compile');
      try {
        return await compileProject(session.state, session.websiteFiles(), {
          cache: compileCacheFor(session),
          offload: (files) => compileWorkers.compile(files)
        });
      } finally {
        end();
      }
    },
    inspectLayout: (pageId, width, opts) =>
      live() ? inspectLayout(pageId, width, opts, live) : Promise.resolve({ error: RUN_PROJECT_GONE }),
    controlPreview: (settings, signal) =>
      live() ? controlPreview(settings, opening, signal) : Promise.resolve({ error: RUN_PROJECT_GONE }),
    fileDiagnostics: () => controller.fileDiagnostics(),
    keptSampleContacts: () => controller.keptSampleContacts(),
    performance: () => controller.performanceStatus(),
    reviewEditions: () => controller.reviewEditions(),
    captureReviewEdition: (runId, request, signal) => controller.captureReviewEdition(request, { runId, signal }),
    notes: { list: () => controller.notesForAi(), make: (draft) => controller.noteForAi(draft) },
    inspectComponent: (steps, signal, scheme) =>
      live()
        ? previewComponents(
            steps,
            { readability: true, gaps: true, budgetMs: INSPECT_COMPONENT_BUDGET_MS, ...(scheme ? { scheme } : {}) },
            signal
          )
        : Promise.resolve([]),
    checkMotion: async (at, signal) => {
      if (!win || win.isDestroyed()) return { status: 'unchecked', why: 'The editor is closed.' };
      if (!live()) return { status: 'unchecked', why: RUN_PROJECT_GONE };
      if ('definitionId' in at) {
        // On no page yet: its isolated preview (Component Studio's), once the preview has what the run left.
        if (!(await controller.previewPublished(session.revision, 10_000)) || signal.aborted || !live())
          return {
            status: 'unchecked',
            why: signal.aborted
              ? 'The check was called off.'
              : !live()
                ? RUN_PROJECT_GONE
                : 'The preview has not caught up with the latest changes.'
          };
        const made = await controller.prepareComponentPreview({ definitionId: at.definitionId });
        const server = controller.previewServerUrl();
        if (!made.ok || !server || signal.aborted || !live()) {
          if (made.ok) void controller.releaseComponentPreview(made.key);
          return {
            status: 'unchecked',
            why: !made.ok
              ? made.message
              : signal.aborted
                ? 'The check was called off.'
                : !live()
                  ? RUN_PROJECT_GONE
                  : 'The preview is not running.'
          };
        }
        try {
          return await motionChecker.check(server, made.path, [{ ctx: previewCtx(at.definitionId), node: PREVIEW_NODE_ID }], signal);
        } finally {
          void controller.releaseComponentPreview(made.key);
        }
      }
      const { pageId, targets } = at;
      const page = Object.hasOwn(session.state.pages, pageId) ? session.state.pages[pageId] : undefined;
      if (!page) return { status: 'unchecked', why: 'There is no such page on the site.' };
      // Loaded once the preview serves the page as the run left it.
      const ready = await controller.previewRouteReady(page.route, session.revision);
      const server = controller.previewServerUrl();
      if (!ready || !server || signal.aborted || !live())
        return {
          status: 'unchecked',
          why: signal.aborted
            ? 'The check was called off.'
            : !live()
              ? RUN_PROJECT_GONE
              : 'The preview is not running, or has not caught up with the latest changes.'
        };
      return motionChecker.check(server, page.route, targets, signal);
    },
    // A picture of the project the run is in, while it is still the one open (#4267): described as the editor's own
    // requests are, and stopped with the run, AI features turning off, a key removed or the project closing.
    describeImage: async (session, request, signal, disclosed) => {
      const open = controller.session;
      const opening = controller.openingKey;
      // A project closing has no opening any more: nothing of it is described from then on.
      if (!open || open !== session || controller.quitting || !opening)
        return {
          ok: false as const,
          reason: 'cancelled' as const,
          message: 'The project was closed before the picture could be described.'
        };
      const target = describeTarget(open.state, open.dir, request);
      if (typeof target === 'string') return { ok: false as const, reason: 'image' as const, message: target };
      // Only where the run told the model (and so the author) a picture goes: the models its chat named, never a plan
      // from Settings as they are now.
      const named = disclosedTries.get(disclosed);
      if (!named) return { ok: false as const, reason: 'failed' as const, message: SETTINGS_CHANGED };
      const described = await imageDescriber.describe(target, {
        signal,
        pinned: {
          tries: named.tries,
          // The local server as Settings name it now, with its key as it is now, read once the description is under way:
          // a server moved since the run started gets nothing.
          local: async () => {
            const endpoint = await localEndpoint((await loadSettings()).settings.ai);
            return named.server !== null && localServerKey(endpoint.baseURL) !== named.server ? null : endpoint;
          }
        },
        current: () => !controller.quitting && controller.session === open && controller.openingKey === opening
      });
      // A picture the assistant has described is never described again automatically (#4269), even once its request is
      // undone or rolled back.
      if (described.ok) autoAlt.described(open, () => controller.session === open && controller.openingKey === opening, target.asset);
      return described;
    },
    sources: (signal, runId, reads) => controller.agentSources(signal, runId, reads),
    endpoints: (session, runId, signal) => controller.agentEndpoints(session, runId, signal),
    shopify: (session, runId, signal, reads) => controller.agentShopify(session, runId, signal, reads),
    library: () => controller.agentLibrary(),
    fontLibrary: () => controller.agentFontLibrary(),
    images: () => controller.agentImages()
  };
}

/**
 * A draft of conversation `conversationId`'s branch head for a variation's request (#5176), in `session`, the project open
 * now: its batches checked as the project's own are and kept in memory, compiled and measured on an isolated page of the
 * one preview server, never the canvas. Refused once that project is no longer the one open.
 */
async function variationHost(
  session: NonNullable<typeof controller.session>,
  conversationId: string
): Promise<{ host: RunHost; dispose(): Promise<void> } | { error: string }> {
  const opening = controller.openingKey;
  const live = () => controller.session === session && controller.openingKey === opening;
  if (!opening || !live()) return { error: RUN_PROJECT_GONE };
  const seed = await session.draftSeed(conversationId);
  if (!seed.ok) return { error: seed.message };
  if (!live()) {
    session.unpinDesign(seed.pin);
    return { error: RUN_PROJECT_GONE };
  }
  const draft = new DraftSession(session, conversationId, seed);
  return variationRunHost(draft, {
    // The project's own build-check outcomes: a file the draft has as the project does is not compiled again.
    compile: (state) =>
      compileProject(state, undefined, { cache: compileCacheFor(session), offload: (files) => compileWorkers.compile(files) }),
    prepare: (state, pageId) => controller.prepareDraftPage(state, pageId, opening),
    release: (key) => controller.releaseComponentPreview(key).catch(() => undefined),
    prepared: (key) => controller.hasComponentPreview(key),
    previewUrl: () => controller.previewServerUrl(),
    inspect: (req, signal, target) => layoutInspector.inspect(req, signal, undefined, target),
    live
  });
}

/** Whether any AI request was admitted, and which one held the project, as the orchestrator last said (#5169). */
let aiWasBusy = false;
let aiHolder: string | null = null;
export const projectAssistant = projectChat(() => controller.openingKey, {
  session: () => controller.session,
  // A request works on the project open as it is admitted, and only while that is still the one open: one closing has
  // no opening any more (its requests are stopped as it goes), so nothing more is admitted to it.
  host: (session) =>
    controller.session && controller.session === session && controller.openingKey ? liveRunHost(controller.session) : null,
  variation: (session, conversationId) =>
    controller.session && controller.session === session && controller.openingKey
      ? variationHost(controller.session, conversationId)
      : Promise.resolve({ error: RUN_PROJECT_GONE }),
  learning: () => learning,
  // The installed Help (#5810), the same service Welcome's chat and the Help view use, in the editor's language.
  help: { library: help, locale: editorLocale },
  // The open project's startup brief (#5341), taken by the first request admitted to it, and only from that project.
  takeStartupBrief: (session) =>
    controller.session && controller.session === session ? controller.takeStartupBrief(controller.session) : null,
  ...(perf.on ? { perfSpan: (name: string) => perf.span(name) } : {}),
  adapter: markedAdapter(orchestratorDeps.adapter),
  routes: routeOptions,
  // The model a request that names none goes to (#5169), bound as it is admitted so that it waits its turn on the
  // right model and never goes to another.
  defaultRecipient,
  teacher: teacherRecipient,
  // A teacher with frontier access can ask the adviser a question with selected project files.
  consultant: teacherConsultant,
  deviceAdviser,
  projectFiles: stateToDocs,
  automated,
  autoCompact: async () => (await loadSettings()).settings.ai.autoCompact,
  emit: (e) => {
    aiJournal?.record(e);
    controller.send('ai:event', e);
    // A live-session collaborator's request is followed by that guest too (#769), as far as it is safe to share.
    controller.live.aiEvent(e);
  },
  inspectWebsite: (url, opts) =>
    win && !win.isDestroyed()
      ? websiteInspector.inspect(url, opts)
      : Promise.resolve({ ok: false as const, reason: 'stopped' as const, message: 'The editor is closed.' }),
  describer: (chat) => describerDestinationNow(chat),
  webPages: (signal) => createWebPageHost(signal, { parser: webPageParser }),
  // Told as each request is admitted, starts and ends (#5169). The editor hears who holds the project now; once the
  // request that held it has let go (whatever else goes on, a question or the next edit about to start), what the file
  // watches and sources were told meanwhile is looked at.
  onBusyChange: (busy) => {
    if (busy !== aiWasBusy) perf.mark(busy ? 'ai.runStart' : 'ai.runEnd');
    aiWasBusy = busy;
    const holder = projectAssistant.ready.editRunId;
    const released = aiHolder !== null && aiHolder !== holder;
    aiHolder = holder;
    controller.broadcast();
    if (released || !busy) controller.aiEnded();
  },
  codeEnabled: async () => (await loadSettings()).settings.developerMode,
  offline: () => !net.isOnline(),
  perf
});
// Only a request that may change the site holds it: a read-only question leaves the author editing, exporting
// and resolving conflicts as usual.
// A test's deadline for the assistant stops it from here, whatever the test or the window is doing then.
aiJournal?.onSpent(() => {
  projectAssistant.current?.stop();
  fixAbort?.abort();
  imageDescriber.stopAll();
  startupChat.stop();
  for (const test of testAborts) test.abort();
});
controller.aiBusy = () => projectAssistant.current?.editing ?? false;
controller.aiRunId = () => projectAssistant.current?.editRunId ?? null;
controller.admitSave = (runId) => projectAssistant.current?.admitSave(runId) ?? null;
controller.admitAnswerImage = (runId, questionId) => projectAssistant.current?.admitAnswerImage(runId, questionId) ?? null;
controller.onSessionOpened = async (s) => {
  projectAssistant.current?.reset();
  // Another app took the project over: stop the requests working on it (the session already refuses their writes).
  s.on('lock-lost', () => projectAssistant.current?.stop(s));
  // History put a conversation's design on the site (#5397): the chat shows that conversation, here and in the editor.
  s.on('site-conversation', (id: string | null) => {
    const workspaceKey = controller.openingKey;
    void projectAssistant
      .run((agent) => agent.followSite(s, id))
      .then(
        (conversation) => {
          if (!conversation || !workspaceKey || controller.session !== s || controller.openingKey !== workspaceKey) return;
          // The one a reload of the editor restores, before the editor has heard of it.
          controller.saveLocalState({ chatConversation: conversation.id }, workspaceKey);
          controller.send('ai:followSite', { workspaceKey });
        },
        () => undefined
      );
  });
};

/**
 * Send a request to the assistant: the author's from the editor, or a live-session collaborator's (`delegation`,
 * #769), which goes through the same checks and the same test limit on requests, with this computer's provider.
 */
export async function sendAi(
  text: string,
  ctx: unknown,
  conversationId?: string,
  recipient?: unknown,
  delegation?: RunDelegation
): Promise<{ ok: boolean; runId?: string; message?: string }> {
  perf.mark('ai.send', { mode: (ctx as { mode?: unknown } | null)?.mode === 'ask' ? 'ask' : 'edit' });
  // Refused before it is recorded: with AI off, a message never joins a conversation it can't be answered in.
  if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
  if (readOnlyReason() && !((ctx as { mode?: unknown } | null)?.mode === 'ask' && controller.session?.readOnly?.canUnlock))
    return { ok: false, message: readOnlyReason()! };
  // A test may cap the requests the assistant starts (ai-journal.ts): one past the cap never reaches a model.
  if (aiJournal && !aiJournal.admit()) return { ok: false, message: AI_TURNS_SPENT };
  const sent = await projectAssistant.ready.send(text, ctx as ChatContext, conversationId, recipient, delegation);
  if (!sent.ok) aiJournal?.giveBack();
  // Admitted just before the deadline, but started after it stopped everything: stopped now.
  else if (aiJournal?.turns().spent && sent.runId) void projectAssistant.ready.stopRun(sent.runId);
  return sent;
}

// A live-session collaborator the host allows AI editing asks the assistant here (#769), with this computer's
// provider and the same checks and test limit as the author's own requests (live/host-ai.ts).
export const hostAi = liveHostAi({
  state: () => controller.session?.state ?? null,
  opening: () => controller.openingKey,
  send: (text, context, delegation) => projectAssistant.run(() => sendAi(text, context, undefined, undefined, delegation)),
  stop: (runId, how) => projectAssistant.current?.stopRun(runId, how) ?? Promise.resolve(),
  answer: (runId, questionId, answer) => projectAssistant.current?.answer(runId, questionId, answer) ?? false
});
// Not while AI features are off (#3385): collaborators are told the host's AI isn't open to them, and their grants wait.
controller.live.ai = hostAi;

// Let a running request finish reverting, and its turn be saved, before the project lock is released.
controller.onSessionClosing = () => {
  // A picture's description is the project's: none is waited for, or kept, once it closes.
  imageDescriber.stopAll();
  // A run's layout check or component inspection under way ends now, so the run can: the project it measures is going.
  // Project health's check of its pages with them.
  responsiveChecks.cancelAll();
  layoutInspector.dispose();
  componentInspector.dispose();
  return projectAssistant.current?.close() ?? Promise.resolve();
};
