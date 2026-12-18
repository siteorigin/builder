/**
 * Who answers an AI request: the providers, the routes to them, the image describer, and the chat on Welcome.
 */
import { net, app } from 'electron';
import { perf } from '../perf';
import type { ProviderId } from '@shared/api';
import { installedCatalogue } from '../packs/installed';
import { readPackFile } from '../packs/files';
import { createCloudProviders } from '../cloud-providers';
import {
  loadSettings,
  siteOriginOrigin,
  siteOriginSession,
  recordSiteOriginCheck,
  localCheckEpoch,
  localEndpoint,
  localCheckRecorder,
  getKey,
  savedAutoAlt,
  recentsToFind,
  recentsToTeach
} from '../settings';
import { SiteOriginAdapter } from '@agent/siteorigin';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { localServerKey } from '@shared/local';
import type { Recipient } from '@shared/turn-model';
import type { OpenedAdapter } from '@agent/orchestrator-shared';
import { bindDeviceAdviser } from '../device-advice';
import type { FrontierProvider } from '@shared/ai-routing';
import { type RouteOptions, offeredTiers } from '@agent/routing';
import { chatDevice, editorDevice, onDeviceModels, personalizeDevice } from '../on-device';
import { studentModel } from '@shared/ai-students';
import { LocalAdapter, openLocalAdapter, listedProblem, listLocalModels } from '@agent/local';
import { modelCopyOfLibraryImage, coverCopyInWorker } from '../project/assets';
import { createImageDescriber, SETTINGS_CHANGED } from '../image-describer';
import { createAutoAlt } from '../auto-alt';
import { createBundledModel } from '../bundled-model';
import { createPersonalizer } from '../personalize';
import { createStartupChat } from '../startup-chat';
import { startupProjectTool } from '../startup-project-tool';
import { startupHelpTools } from '../startup-help-tools';
import { MOVED as STARTUP_MODEL_MOVED } from '../startup-chat-model';
import { designCoverTool } from '../startup-cover-tool';
import { designInventory } from '@catalogue/design-inventory';
import { AI_OFF_MESSAGE, DESCRIBER_MODELS, type Describer, describerDestination } from '@agent/describe-image';
import { errorText } from '../main-errors';
import { aiFeaturesOn } from './state';
import { aiJournal, automated } from './launch';
import { controller, help } from './services';
import { teacherRecipient, learning, TEACHER_ONLY } from './recording';
import { editorLocale } from './language';
import { themeCatalogueService, catalogueImagesService } from './themes';

export const AI_TURNS_SPENT = 'This test session allows no more AI requests (its limit or its time is used up), so nothing was sent.';
/** Why nothing is sent while AI features are off (#3385): no request of any kind reaches a provider then. */
export const AI_OFF = AI_OFF_MESSAGE;
export const TEACHER_NO_GUEST_AI =
  'This launch records teaching chats and sends them to its teacher alone, so it sends nothing to the AI of a live session you joined.';
// The flag closes admission the moment AI features go off, before the settings change is even written (app:setSettings).
export const aiFeaturesOff = async () => !aiFeaturesOn || !(await loadSettings()).settings.ai.enabled;
/** In a test with a deadline, a provider call that would start after it is refused, wherever in a request it comes. */
export const deadlineFetch: typeof fetch | undefined = aiJournal
  ? (input, init) => (aiJournal?.turns().spent ? Promise.reject(new Error(AI_TURNS_SPENT)) : fetch(input, init))
  : undefined;
export let fixAbort: AbortController | null = null;
export function setFixAbort(next: AbortController | null): void {
  fixAbort = next;
}
/** Connection tests in flight, stopped with everything else when a remote server is no longer allowed. */
export const testAborts = new Set<AbortController>();
/** Connection tests of a cloud provider under way, which AI features turning off stops (#3385). */
export const cloudTestAborts = new Set<AbortController>();
/**
 * Work that would reach a provider: admitted only while AI features are on, and registered in the same synchronous step,
 * so AI features turning off (which closes admission before it sweeps the registered work) always stops it (#3385).
 */
export function admitAi(work: Set<AbortController>): AbortController | null {
  if (!aiFeaturesOn) return null;
  const abort = new AbortController();
  work.add(abort);
  return abort;
}

/** OpenAI and Anthropic, each loaded with its SDK the first time it is used (cloud-providers.ts). */
export const cloudProviders = createCloudProviders();

/**
 * The free SiteOrigin AI tier's options (#3865): the app's one session, and a fetch that sends nothing once AI features
 * are off, whatever was under way, so a session renewed meanwhile is never followed by a request. `signal` stops a
 * connection test's requests with it.
 */
export const siteOriginOptions = (signal?: AbortSignal) => {
  const send = deadlineFetch ?? fetch;
  const gated: typeof fetch = (input, init) =>
    !aiFeaturesOn || signal?.aborted
      ? Promise.reject(Object.assign(new Error(AI_OFF), { name: 'AbortError' }))
      : send(input, signal ? { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal } : init);
  return { origin: siteOriginOrigin(), auth: siteOriginSession().auth, fetch: gated, onCheck: recordSiteOriginCheck };
};

/**
 * Open only the adviser named at launch, with the opt-in session's separate credential.
 */
export async function teacherConsultant(signal?: AbortSignal) {
  const endpoint = learning?.teacher ? learning.teacherConsultant : null;
  const teacherLimits = learning?.teacherLimits;
  if (!endpoint || !teacherLimits) return { error: 'This launch records no runs with frontier access.' };
  const s = (await loadSettings()).settings.ai;
  if (!aiFeaturesOn || !s.enabled || signal?.aborted) return { error: AI_OFF };
  if (endpoint.host === 'openai') {
    const { openAstraConsultant } = await import('@agent/openai');
    return { adapter: openAstraConsultant(endpoint.key, teacherLimits, deadlineFetch), provider: 'openai' as const, model: endpoint.model };
  }
  const adapter = new LocalAdapter(
    { baseURL: endpoint.baseURL, model: endpoint.model, apiKey: endpoint.key, allowRemote: true, toolMode: 'native' },
    { fetch: deadlineFetch, teacherLimits }
  );
  return { adapter, provider: 'local' as const, model: endpoint.model, standIn: { host: endpoint.host, model: endpoint.model } };
}

/** A direct local edit can use only the author's saved OpenAI key, independent of routing and teaching. */
export const deviceAdviser = (device: OpenedAdapter) =>
  bindDeviceAdviser(device, {
    editor: editorDevice,
    allowed: () => !learning?.teacher && aiFeaturesOn && net.isOnline(),
    readKey: async () => ((await aiFeaturesOff()) ? null : getKey('openai')),
    fetch: deadlineFetch
  });

export async function orchestratorAdapter(signal?: AbortSignal) {
  return orchestratorDeps.adapter(signal);
}

export const orchestratorDeps = {
  adapter: async (signal?: AbortSignal, want?: Recipient | null, pinned = false) => {
    const s = (await loadSettings()).settings.ai;
    // Every request reaches a provider through here (chat, a collaborator's, a code fix): none while AI is off.
    if (!aiFeaturesOn || !s.enabled) return { error: AI_OFF, repair: 'settings' };
    // A teacher launch (#4919) sends only to its teacher, opened here and nowhere else, so only its runs teach
    // (teacherFor). A code fix or a request for any other model cannot be recorded as
    // teaching, and an AI driving the launch is told so rather than having them answered by another model.
    const teaching = teacherRecipient();
    if (teaching) {
      const endpoint = learning?.teacherEndpoint;
      const teacherLimits = learning?.teacherLimits;
      if ('error' in teaching || !endpoint || !teacherLimits) return { error: 'error' in teaching ? teaching.error : TEACHER_ONLY };
      if (want?.provider !== 'local' || want.localServer !== teaching.localServer || want.model !== endpoint.model)
        return { error: TEACHER_ONLY };
      const adapter = new LocalAdapter(
        { baseURL: endpoint.baseURL, model: endpoint.model, apiKey: endpoint.key, allowRemote: true, toolMode: 'native' },
        { fetch: deadlineFetch, teacherLimits }
      );
      return {
        adapter,
        model: endpoint.model,
        provider: 'local' as const,
        localServer: teaching.localServer!,
        teacher: { host: endpoint.host, model: endpoint.model }
      };
    }
    // The conversation's own model (#3393), or the default model for a request that names none.
    // In particular, a code repair with the offline default must never fall through to a saved provider.
    if (!want && !pinned && s.routing === 'fixed' && s.editorModel)
      return editorDevice.forChat(s.editorModel, studentModel(s.editorModel), s.editorThinking !== false);
    const provider = want?.provider ?? s.provider;
    if (!provider) return { error: 'Choose an AI provider in Settings to use the assistant.', repair: 'settings' };
    // The free tier needs no key: its session is asked for by the first request, not here.
    if (provider === 'siteorigin') return { adapter: new SiteOriginAdapter(siteOriginOptions()), model: SITEORIGIN_AI_MODEL.id, provider };
    if (provider === 'local') {
      if (want?.onDevice) {
        const device = pinned ? onDeviceModels : chatDevice();
        return device.forChat(want.onDevice, want.model, want.deviceThinking);
      }
      const epoch = localCheckEpoch();
      // The same reading of Settings as the provider: a model chosen meanwhile is the next request's. With none
      // chosen, the server's first model takes the request, and the turn says so.
      const saved = await localEndpoint(s);
      // A request pinned to its server (the startup chat's) reaches no other, not even a probe, from this same reading
      // of Settings (#5337). The editor's chat says itself where a message would now go instead.
      if (pinned && want?.provider === 'local' && localServerKey(saved.baseURL) !== (want.localServer ?? null))
        return { error: STARTUP_MODEL_MOVED, repair: 'settings' as const };
      const endpoint = want?.provider === 'local' ? { ...saved, model: want.auto ? '' : (want.model ?? '') } : saved;
      const auto = !endpoint.model;
      // What the request learns about this server and model is what Chat and Settings show until something newer.
      const record = localCheckRecorder(endpoint, epoch);
      let used = endpoint.model;
      const opened = await openLocalAdapter(endpoint, { signal, onCheck: (check) => record(check, used) });
      if ('error' in opened) return opened.setup ? { error: opened.error, repair: 'settings' } : { error: opened.error };
      used = opened.model;
      // The server the request goes to, from the same reading of Settings: the turn names it, and a message the composer
      // meant for another server is refused before anything is sent.
      const localServer = localServerKey(endpoint.baseURL);
      return { ...opened, provider, ...(auto ? { auto: true } : {}), ...(localServer ? { localServer } : {}) };
    }
    let key: Awaited<ReturnType<typeof getKey>>;
    try {
      key = await getKey(provider);
    } catch (e) {
      // Locked or unreadable: a new key could not be saved over them either, so it is Settings that helps.
      return { error: errorText(e), repair: 'settings' };
    }
    if (!key)
      return {
        error: `Add your ${provider === 'openai' ? 'OpenAI' : 'Anthropic'} API key in Settings to use the assistant.`,
        repair: 'key'
      };
    const model = (want?.provider === provider && want.model) || s.models[provider];
    const made = await cloudProviders.adapter(provider, key.key, model);
    return 'error' in made ? made : { adapter: made.adapter, model, provider };
  }
} as {
  adapter: (
    signal?: AbortSignal,
    want?: Recipient | null,
    pinned?: boolean
  ) => Promise<
    | {
        adapter: import('@agent/types').AgentModelAdapter;
        model: string;
        provider: ProviderId;
        auto?: boolean;
        localServer?: string;
        teacher?: import('@shared/teacher-endpoints').TeacherEndpointId;
      }
    | { error: string; repair?: 'settings' | 'key' }
  >;
};

/**
 * The tiers automatic routing may send a request to now (#3866): the free SiteOrigin AI tier while AI features are on;
 * a local model loaded by SiteOrigin Studio, independent of any server in Settings; and
 * the frontier model Settings name for routing, once its provider has a key. Nothing is asked of any server here.
 */
export async function routeOptions(editor = true): Promise<RouteOptions> {
  const s = (await loadSettings()).settings.ai;
  if (!aiFeaturesOn || !s.enabled) return offeredTiers({ on: false, local: null, frontier: { provider: null, model: null, key: false } });
  const key = s.frontier ? await getKey(s.frontier).catch(() => null) : null;
  return offeredTiers({
    on: true,
    offline: !net.isOnline(),
    local: editor ? chatDevice().target : onDeviceModels.target,
    editorThinking: editor && !!editorDevice.target && s.editorThinking !== false,
    frontier: { provider: s.frontier, model: s.frontier ? s.models[s.frontier] : null, key: !!key }
  });
}

/**
 * The model a request that names none goes to (#5169): the provider Settings name and, for a local server, its address
 * and the model chosen there (the server's first one when none is). Null while AI features are off or none is set up.
 */
export async function defaultRecipient(editor = true): Promise<Recipient | null> {
  const s = (await loadSettings()).settings.ai;
  if (!aiFeaturesOn || !s.enabled || !s.provider) return null;
  if (editor && s.routing === 'fixed' && s.editorModel)
    return {
      provider: 'local',
      model: studentModel(s.editorModel),
      onDevice: s.editorModel,
      ...(s.editorThinking === false ? {} : { deviceThinking: true as const })
    };
  // The model Settings name for it now, so a change in Settings meanwhile never redirects a request still waiting.
  if (s.provider !== 'local') return { provider: s.provider, model: s.models[s.provider] || null };
  const endpoint = await localEndpoint(s);
  return {
    provider: 'local',
    model: endpoint.model || null,
    localServer: localServerKey(endpoint.baseURL),
    ...(endpoint.model ? {} : { auto: true as const })
  };
}

/** One reading of the AI setup, as the image describer chooses its model from it, and the local server it names. */
async function describerFacts() {
  const s = (await loadSettings()).settings.ai;
  const endpoint = s.routing === 'fixed' && s.provider === 'local' ? await localEndpoint(s) : null;
  return {
    facts: {
      on: aiFeaturesOn && s.enabled && !teacherRecipient(),
      routing: s.routing,
      provider: s.provider,
      frontier: s.frontier,
      models: s.models,
      local: { model: endpoint?.model, server: endpoint ? localServerKey(endpoint.baseURL) : null }
    },
    local: endpoint
  };
}

/**
 * Where the image describer would send a picture for a run whose chat goes to `chat` (#4267), for the assistant's
 * prompts, or null when it has nowhere to: Settings and the saved keys are read, and nothing is sent. A picture goes
 * only where the chat itself goes: OpenAI's or Anthropic's light model for a chat on that provider (with its key), or
 * the chat's own model on the chat's own local server. A chat on SiteOrigin AI has none: its pictures never go to
 * another provider. Each answer is kept with the models it names (`disclosedTries`), and a description for that run is
 * made with those alone.
 */
export async function describerDestinationNow(chat: {
  provider: ProviderId;
  model: string;
  localServer?: string | null;
}): Promise<string | null> {
  if (!aiFeaturesOn) return null;
  const s = (await loadSettings()).settings.ai;
  if (!s.enabled) return null;
  const hosted = async (provider: FrontierProvider) =>
    (await getKey(provider).catch(() => null))?.key ? [{ provider, model: DESCRIBER_MODELS[provider] } as Describer] : [];
  let tries: Describer[] = [];
  if (chat.provider === 'openai' || chat.provider === 'anthropic') tries = await hosted(chat.provider);
  else if (chat.provider === 'local') {
    // The chat's own server, as Settings name it still: one changed since the chat opened gets nothing of its pictures.
    const endpoint = await localEndpoint(s);
    if (chat.localServer && localServerKey(endpoint.baseURL) === chat.localServer) tries = [{ provider: 'local', model: chat.model }];
  }
  if (!tries.length) return null;
  const text = describerDestination(tries, chat.provider === 'local' ? (chat.localServer ?? null) : null);
  disclosedTries.delete(text);
  disclosedTries.set(text, { tries, server: chat.provider === 'local' ? (chat.localServer ?? null) : null });
  // A few are kept: a run reads it once as it starts, and the latest ones are the runs still going.
  for (const old of disclosedTries.keys()) if (disclosedTries.size > 16) disclosedTries.delete(old);
  return text;
}

/** The models (and local server) each destination given to a run names, by its words (describerDestinationNow). */
export const disclosedTries = new Map<string, { tries: Describer[]; server: string | null }>();

/**
 * Describing library images for their alt text (#4262), for the editor and the main process's own work: the model is
 * chosen from one reading of Settings, as chat would reach it, and only a small copy of the picture is sent.
 */
export const imageDescriber = createImageDescriber({
  // A teacher launch describes no picture: only its teacher may answer anything in it, and the students take no pictures.
  aiOn: () => aiFeaturesOn && !teacherRecipient(),
  facts: describerFacts,
  device: () => onDeviceModels.describer(),
  key: async (provider) => (await getKey(provider))?.key ?? null,
  openHosted: (provider, key, model) => cloudProviders.adapter(provider, key, model),
  openLocal: async (model, local, signal) => {
    if (!local) return { error: SETTINGS_CHANGED };
    const endpoint = { ...local, model };
    // A named model is opened without asking the server anything: it is asked first whether it serves that model, so a
    // server that is not running is said to be so before the picture is ever made ready.
    if (model) {
      const problem = listedProblem(await listLocalModels(endpoint, { signal }), model);
      if (problem) return { error: problem };
    }
    const opened = await openLocalAdapter(endpoint, { signal });
    return 'error' in opened ? { error: opened.error } : opened;
  },
  copy: (dir, asset, signal) => modelCopyOfLibraryImage(dir, asset, signal),
  admit: () => (aiJournal && !aiJournal.admit() ? AI_TURNS_SPENT : null)
});

/**
 * Writing alt text for new images automatically (#4269): only with the model the author turned it on for, only while AI
 * features are on, and only for the project open now.
 */
export const autoAlt = createAutoAlt({
  route: () => (aiFeaturesOn && !teacherRecipient() ? savedAutoAlt() : null),
  choose: () => imageDescriber.choose(),
  describe: (target, route, signal, current) =>
    imageDescriber.describe(target, { route, signal, current: () => !controller.quitting && current() })
});
controller.autoAlt = autoAlt;

/** Ask again which model would describe a picture, after Settings or a key changed (#4269). */
export const refreshAutoAlt = () => void autoAlt.refresh().catch(() => undefined);

/**
 * The model bundled with the app (#128): unavailable until the process that runs it attaches itself. Welcome's
 * chat runs on it.
 */
export const bundledModel = createBundledModel();
bundledModel.attach(onDeviceModels);
// The headless driver can supply a native generation fixture in main. No renderer or packaged build can attach one.
if (automated && !app.isPackaged && process.env.SITEORIGIN_TEST_DEVICE === '1')
  (globalThis as Record<symbol, unknown>)[Symbol.for('siteorigin.test.device')] = onDeviceModels;
bundledModel.subscribe((status) => controller.send('ai:bundledModel', status));
/** Personalize with AI (#4996) drafts on this computer alone: with the offline editor, or the bundled model (#6993). */
const personalizeModel = createBundledModel();
personalizeModel.attach(personalizeDevice);
export const personalizer = createPersonalizer({
  model: personalizeModel,
  aiOn: async () => !(await aiFeaturesOff()),
  progress: (p) => controller.send('ai:personalizeProgress', p)
});
/** The designs New project's gallery offers now are read from: the theme catalogue's view and the themes installed. */
export const startupDesigns = async () => ({ view: await themeCatalogueService().view(), installed: installedCatalogue().packs });

/**
 * The startup chat (#5337): Welcome's assistant for choosing a design to start a new site from, with no project open.
 * The bundled model while it is ready, else the model Settings give the assistant, or the one chosen for it alone. A
 * model that can see pictures may also look at a design's cover (#5338), as the gallery shows it. Every model can look
 * in Studio Help (#5814), and through the recent projects Welcome lists, to open one (#6720).
 */
export const startupChat = createStartupChat({
  bundled: bundledModel,
  teaching: () => {
    const recipient = teacherRecipient();
    if (!recipient) return null;
    if ('error' in recipient) return recipient.error;
    if (!learning?.teachesWelcome || !learning.teacherEndpoint) return TEACHER_ONLY;
    const { host, model } = learning.teacherEndpoint;
    return { recorder: learning, endpoint: { host, model }, projects: recentsToTeach };
  },
  aiOn: async () => !(await aiFeaturesOff()),
  projectOpen: () => !!controller.session || controller.openingKey !== null || controller.remote.active,
  routing: async () => (await loadSettings()).settings.ai.routing,
  defaultRecipient: () => defaultRecipient(false),
  routes: () => routeOptions(false),
  offline: () => !net.isOnline(),
  open: (want, signal) => orchestratorDeps.adapter(signal, want, true),
  localServer: async () => localServerKey((await localEndpoint((await loadSettings()).settings.ai)).baseURL),
  // The designs New project's gallery offers now: the installed themes and the theme catalogue's.
  inventory: async () => {
    const { view, installed } = await startupDesigns();
    return designInventory(view, installed);
  },
  emit: (event) => controller.send('ai:startupChat', event),
  tools: [
    designCoverTool({
      designs: startupDesigns,
      packFile: readPackFile,
      // Asked for as the open design's: the author is waiting on the answer.
      cataloguePicture: (sha256) => catalogueImagesService().get(sha256, 'open'),
      cataloguePreviews: (sha256) => catalogueImagesService().previews(sha256),
      coverCopy: coverCopyInWorker
    }),
    ...startupHelpTools({ help, locale: editorLocale }),
    // Welcome's recent projects, to find one by name and open it (#6720).
    startupProjectTool({ projects: recentsToFind })
  ]
});

/**
 * The adapter a request uses, with `ai.adapterReady` once it is prepared and `ai.modelRequest` as each model turn is
 * asked for, while marks are on (scripts/perf/README.md, the `aiEdit` scenario); the adapter itself when they are off.
 */
export const markedAdapter = (open: (typeof orchestratorDeps)['adapter']): (typeof orchestratorDeps)['adapter'] =>
  perf.on
    ? async (signal, want) => {
        const made = await open(signal, want);
        perf.mark('ai.adapterReady');
        if ('error' in made) return made;
        const { adapter } = made;
        const stream = adapter.streamTurn.bind(adapter);
        adapter.streamTurn = (req, sig, note) => {
          perf.mark('ai.modelRequest');
          return stream(req, sig, note);
        };
        return made;
      }
    : open;
