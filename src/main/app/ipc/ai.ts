/**
 * The editor's requests about AI outside the project's conversations: providers, code fixes, descriptions, and Welcome's chat.
 */
import type { DescribeImageResult, ProviderId, ProviderConnectResult } from '@shared/api';
import { CredentialsLockedError } from '../../credential-protection';
import {
  providerStatuses,
  setKey,
  localCheckEpoch,
  localEndpoint,
  localCheckRecorder,
  getKey,
  loadSettings,
  recordKeyCheck
} from '../../settings';
import { testSiteOrigin } from '@agent/siteorigin';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { testLocal, listLocalModels, listedProblem, discoverLocalContext } from '@agent/local';
import { packagesUsed, componentSources, projectTokenVars } from '../../codecheck';
import { checkSvelteSource, codeContractNames } from '../../codecheck-offload';
import { sourceContract } from '../../source-contract';
import { describeTarget, describeRoute } from '../../image-describer';
import type { PersonalizeRequest, PersonalizeResult } from '@shared/personalize';
import { errorText } from '../../main-errors';
import { fixComponentSource } from '@agent/fixer';
import { type ChatRecord, recordedAdapter } from '@agent/learning';
import { newId } from '@shared/ids';
import { aiFeaturesOn } from '../state';
import { aiJournal } from '../launch';
import { controller } from '../services';
import { learning } from '../recording';
import {
  AI_TURNS_SPENT,
  fixAbort,
  setFixAbort,
  orchestratorAdapter,
  imageDescriber,
  autoAlt,
  bundledModel,
  personalizer,
  startupChat,
  refreshAutoAlt,
  admitAi,
  cloudTestAborts,
  AI_OFF,
  aiFeaturesOff,
  siteOriginOptions,
  testAborts,
  deadlineFetch,
  cloudProviders
} from '../providers';
import { handle } from './handle';

export function registerAssistantTools() {
  handle('ai:fixCode', async (source: string, manifest?: unknown) => {
    if (aiJournal && !aiJournal.admit()) return { ok: false, message: AI_TURNS_SPENT };
    // One fix at a time; closing the code editor cancels it (ai:cancelFix). The controller is registered
    // before anything is awaited so a cancel can never miss it.
    fixAbort?.abort();
    const abort = new AbortController();
    setFixAbort(abort);
    try {
      // The assistant's policy allows no npm package (#1480): a fix of code that uses one, itself or through a project
      // component it imports, could only pass by dropping it, so the developer fixes it instead.
      const session = controller.session;
      const state = session?.state;
      const draft = sourceContract(state, manifest);
      const used = await packagesUsed(String(source), state ? componentSources(state.components) : undefined);
      if (abort.signal.aborted) return { ok: false, cancelled: true, message: 'Canceled' };
      if (used.length)
        return {
          ok: false,
          message: `The assistant can’t fix code that imports npm packages (${used.map((n) => `“${n}”`).join(', ')}), so fix these problems by hand.`
        };
      const ad = await orchestratorAdapter(abort.signal);
      if (abort.signal.aborted) return { ok: false, cancelled: true, message: 'Canceled' };
      if ('error' in ad) return { ok: false, message: ad.error };
      // The repaired code is written by the assistant, so it must pass the assistant's stricter policy, and so
      // must the project components it imports.
      const check = async (src: string) =>
        checkSvelteSource(src, {
          ...draft.check(await codeContractNames(src)),
          strict: true,
          siteApi: true,
          resolve: state ? componentSources(state.components) : undefined,
          ...(session && state
            ? {
                tokens: projectTokenVars(state),
                modules: session.draftModules(src, draft.definitionId)
              }
            : {})
        });
      // Learning mode keeps each fix as a conversation of its own: the code editor's, in no chat.
      const recorder = learning;
      if (!recorder) return await fixComponentSource(ad.adapter, ad.model, String(source), check, abort.signal);
      const fixId = newId('fix');
      const learn = (record: ChatRecord) => recorder.record(fixId, record);
      learn({ type: 'fix', call: 'fixer', provider: ad.provider, model: ad.model, source: String(source) });
      const result = await fixComponentSource(
        recordedAdapter(ad.adapter, learn, { call: 'fixer', provider: ad.provider }),
        ad.model,
        String(source),
        check,
        abort.signal
      );
      learn({ type: 'outcome', call: 'fixer', result });
      return result;
    } finally {
      if (fixAbort === abort) setFixAbort(null);
    }
  });
  handle('ai:cancelFix', () => {
    fixAbort?.abort();
    setFixAbort(null);
  });
  // Describing a library image for its alt text (#4262): it changes nothing, so it answers once verification is done.
  handle('ai:describeImage', async (request: unknown): Promise<DescribeImageResult> => {
    const r = (request && typeof request === 'object' ? request : {}) as { requestId?: unknown; opening?: unknown };
    if (typeof r.requestId !== 'string' || !r.requestId || r.requestId.length > 200)
      return { ok: false, reason: 'failed', message: 'A description needs an ID of its own.' };
    const session = controller.session;
    if (!session || controller.quitting || typeof r.opening !== 'string' || r.opening !== controller.openingKey)
      return { ok: false, reason: 'cancelled', message: 'The project was closed before the image could be described.' };
    const target = describeTarget(session.state, session.dir, request);
    if (typeof target === 'string') return { ok: false, reason: 'image', message: target };
    const opening = r.opening;
    const route = describeRoute((request as { route?: unknown }).route);
    if (route === null) return { ok: false, reason: 'failed', message: 'That model isn’t one SiteOrigin Studio knows.' };
    return imageDescriber.describe(target, {
      requestId: r.requestId,
      ...(route ? { route } : {}),
      current: () => !controller.quitting && controller.session === session && controller.openingKey === opening
    });
  });
  handle('ai:cancelDescribeImage', (requestId: unknown) => typeof requestId === 'string' && imageDescriber.cancel(requestId));
  // Which model a bulk run of descriptions would use (#4266): it opens the model as a description would, and sends nothing.
  // A model that has become available since (a local server started) takes new pictures for automatic alt text (#4269).
  handle('ai:describerChoice', () => autoAlt.ask());
  handle('ai:bundledModel', () => bundledModel.status());
  // A quick brief's draft for a new starter's home page (#4996): it changes nothing, and the editor writes what it keeps.
  handle('ai:personalize', async (request: PersonalizeRequest): Promise<PersonalizeResult> => {
    if (aiJournal && !aiJournal.admit()) return { ok: false, reason: 'failed', message: AI_TURNS_SPENT };
    const session = controller.session;
    const opening = request.opening;
    if (!session || controller.quitting || opening !== controller.openingKey)
      return { ok: false, reason: 'cancelled', message: 'The project was closed before the draft was written.' };
    return personalizer.draft(
      session,
      request,
      () => !controller.quitting && controller.session === session && controller.openingKey === opening
    );
  });
  handle('ai:cancelPersonalize', (requestId: string) => personalizer.cancel(requestId));
  // The startup chat (#5337): Welcome's assistant, with no project open. Its events come as `ai:startupChat`.
  handle('ai:startupChatSend', async (request) => {
    if (controller.quitting) return { ok: false, error: { code: 'stopped', message: 'The app is quitting.' } };
    if (aiJournal && !aiJournal.admit()) return { ok: false, error: { code: 'unavailable', message: AI_TURNS_SPENT } };
    const sent = await startupChat.send(request);
    // A request refused before it started reached no provider: its turn is given back.
    if (!sent.ok) aiJournal?.giveBack();
    return sent;
  });
  handle('ai:startupChatStop', (runId) => startupChat.stop(runId));
  handle('ai:startupChatReset', () => startupChat.reset());
  handle('ai:startupChatState', () => startupChat.state());
}

export function registerProviderRequests() {
  handle('ai:providers', () => providerStatuses());
  handle('ai:setKey', async (p: unknown, key: unknown) => {
    // A key removed stops the descriptions under way with it, and none reads it while it is being saved (#4262). So does
    // any new local key: it may be for another server than the one a description has read from Settings.
    const removal = key === null || (typeof key === 'string' && !key.trim());
    const changing = p === 'local' || ((p === 'openai' || p === 'anthropic') && removal) ? imageDescriber.changingKey(p) : null;
    try {
      await setKey(p, key);
    } finally {
      changing?.();
      refreshAutoAlt();
    }
    return providerStatuses();
  });
  // Tests the key and model as typed in Settings when given, so an unsaved key can be checked before saving.
  handle('ai:test', async (p: ProviderId, typedKey?: unknown, typedModel?: unknown) => {
    if (p !== 'openai' && p !== 'anthropic' && p !== 'local' && p !== 'siteorigin') return { ok: false, message: 'Unknown provider.' };
    const typed = typeof typedKey === 'string' ? typedKey.trim() : '';
    const custom = typeof typedModel === 'string' ? typedModel.trim() : '';
    if (typed.length > 1000 || custom.length > 200) return { ok: false, message: 'That key or model ID is too long.' };
    if (p === 'siteorigin') {
      // The free tier has no key and one model: a test sends one short message, with no project content.
      if (typed || (custom && custom !== SITEORIGIN_AI_MODEL.id))
        return { ok: false, message: 'SiteOrigin AI needs no key and serves one model.' };
      const abort = admitAi(cloudTestAborts);
      if (!abort) return { ok: false, message: AI_OFF };
      try {
        if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
        if (aiJournal && !aiJournal.admit()) return { ok: false, message: AI_TURNS_SPENT };
        const r = await testSiteOrigin(siteOriginOptions(abort.signal), abort.signal);
        return abort.signal.aborted ? { ok: false, message: AI_OFF } : r;
      } finally {
        cloudTestAborts.delete(abort);
      }
    }
    if (p === 'local') {
      // Registered before the saved setup is read, so remote access withdrawn or AI features turned off meanwhile stops it too.
      const abort = admitAi(testAborts);
      if (!abort) return { ok: false, message: AI_OFF };
      try {
        if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
        // A connection test asks the provider too: a test's cap counts it like any other request.
        if (aiJournal && !aiJournal.admit()) return { ok: false, message: AI_TURNS_SPENT };
        const epoch = localCheckEpoch();
        const endpoint = await localEndpoint();
        const record = localCheckRecorder(endpoint, epoch);
        const r = await testLocal(
          { ...endpoint, apiKey: typed || endpoint.apiKey, model: custom || endpoint.model },
          { signal: abort.signal }
        );
        // A typed key is not saved yet, so what it showed is not the saved setup's; a stopped test showed nothing.
        if (!typed && !custom && !abort.signal.aborted)
          record(r.ok ? { ok: true } : { ok: false, stage: r.stage ?? 'server', message: r.message }, r.model);
        return r;
      } finally {
        testAborts.delete(abort);
      }
    }
    // Every request of the test (OpenAI's falls back to a second) stops with AI features (#3385).
    const abort = admitAi(cloudTestAborts);
    if (!abort) return { ok: false, message: AI_OFF };
    try {
      if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
      if (aiJournal && !aiJournal.admit()) return { ok: false, message: AI_TURNS_SPENT };
      let key = typed;
      try {
        key ||= (await getKey(p))?.key ?? '';
      } catch (e) {
        return { ok: false, message: errorText(e) };
      }
      if (!key) return { ok: false, message: 'No API key is set.' };
      const model = custom || (await loadSettings()).settings.ai.models[p];
      const send = deadlineFetch ?? fetch;
      const stoppable: typeof fetch = (input, init) =>
        abort.signal.aborted || !aiFeaturesOn
          ? Promise.reject(new Error(AI_OFF))
          : send(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, abort.signal]) : abort.signal });
      if (abort.signal.aborted) return { ok: false, message: AI_OFF };
      const r = await cloudProviders.test(p, key, model, { fetch: stoppable });
      if (abort.signal.aborted) return { ok: false, message: AI_OFF };
      // A check of the key and model in use is what Settings shows for them until either changes.
      if (!typed && !custom) await recordKeyCheck(p, model, key, r);
      return r;
    } finally {
      cloudTestAborts.delete(abort);
    }
  });
  // Connect (#3387): one short message checks the typed key, and the key is saved only once that passes, so a key
  // Connect saved is one the provider has answered. A key that passes but cannot be saved is said to be so.
  handle('ai:connect', async (p: unknown, typedKey: unknown, typedModel?: unknown): Promise<ProviderConnectResult> => {
    if (p !== 'openai' && p !== 'anthropic') return { result: { ok: false, message: 'Unknown provider.' } };
    const key = typeof typedKey === 'string' ? typedKey.trim() : '';
    const custom = typeof typedModel === 'string' ? typedModel.trim() : '';
    if (!key) return { result: { ok: false, message: 'Paste a key first.' } };
    if (key.length > 1000 || custom.length > 200) return { result: { ok: false, message: 'That key or model ID is too long.' } };
    // Stopped by AI features turning off, as a connection test is (#3385).
    const abort = admitAi(cloudTestAborts);
    if (!abort) return { result: { ok: false, message: AI_OFF } };
    try {
      if (await aiFeaturesOff()) return { result: { ok: false, message: AI_OFF } };
      // The check asks the provider: a turn cap counts it like any other request.
      if (aiJournal && !aiJournal.admit()) return { result: { ok: false, message: AI_TURNS_SPENT } };
      const model = custom || (await loadSettings()).settings.ai.models[p];
      const send = deadlineFetch ?? fetch;
      const stoppable: typeof fetch = (input, init) =>
        abort.signal.aborted || !aiFeaturesOn
          ? Promise.reject(new Error(AI_OFF))
          : send(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, abort.signal]) : abort.signal });
      const result = await cloudProviders.test(p, key, model, { fetch: stoppable });
      if (abort.signal.aborted) return { result: { ok: false, message: AI_OFF } };
      if (!result.ok) return { result };
      try {
        await setKey(p, key);
      } catch (e) {
        // Saved keys that are locked say how to unlock them; anything else is the file system's own words.
        return {
          result: {
            ok: false,
            reason: 'save',
            message: e instanceof CredentialsLockedError ? `Your saved keys are locked. ${e.message}` : errorText(e)
          }
        };
      }
      await recordKeyCheck(p, model, key, result);
      return { result, providers: await providerStatuses() };
    } finally {
      cloudTestAborts.delete(abort);
    }
  });
  // Always the saved server, so a key is only ever sent to the address the user saved.
  handle('ai:localModels', async () => {
    // Registered as a test is, so AI features turning off, or remote access withdrawn, stops it too.
    const abort = admitAi(testAborts);
    if (!abort) return { ok: false, models: [], message: AI_OFF };
    try {
      if (await aiFeaturesOff()) return { ok: false, models: [], message: AI_OFF };
      const epoch = localCheckEpoch();
      const endpoint = await localEndpoint();
      const record = localCheckRecorder(endpoint, epoch);
      const found = await listLocalModels(endpoint, { signal: abort.signal });
      // A stopped look showed nothing about the server.
      if (abort.signal.aborted) return { ok: false, models: [], message: AI_OFF };
      const problem = listedProblem(found, endpoint.model);
      record(problem ? { ok: false, stage: 'server', message: problem } : { listed: found.models });
      // Which server answered, so Settings shows the list for that server only.
      return { ...found, server: endpoint.baseURL };
    } finally {
      testAborts.delete(abort);
    }
  });
  // The saved server only, as above. A read for the composer: it records nothing about the server.
  handle('ai:localContext', async (model: unknown) => {
    // Registered before the saved setup is read, as a test is, so remote access withdrawn or AI features turned off
    // meanwhile stops it too.
    const abort = admitAi(testAborts);
    if (!abort) return { server: '', reportedWindow: null };
    try {
      if (await aiFeaturesOff()) return { server: '', reportedWindow: null };
      const endpoint = await localEndpoint();
      const found = typeof model === 'string' ? await discoverLocalContext({ ...endpoint, model }, { signal: abort.signal }) : {};
      return { server: endpoint.baseURL, reportedWindow: found.windowTokens ?? null };
    } finally {
      testAborts.delete(abort);
    }
  });
}
