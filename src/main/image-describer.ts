/**
 * Describing a library image for its alt text with a lightweight vision model (#4262), for the editor and for the main
 * process's own background work alike. It chooses the model (agent/describe-image.ts), has the media worker make a
 * small copy of the picture, sends the copy with the instruction alone (agent/read-image.ts), and shapes the answer. It
 * never changes the project: callers write what they keep through the usual edits.
 *
 * Every description is registered the moment it is asked for, before anything is awaited, so AI features turning off,
 * a test's deadline, a provider's key being removed or the caller cancelling always stops it: nothing is sent after.
 */
import type { DescribeImageRequest, DescribeImageResult, DescriberChoice, DescriberRoute, ProviderId } from '@shared/api';
import type { FrontierProvider } from '@shared/ai-routing';
import type { AssetRecord, ProjectState } from '@shared/types';
import { collectionLanguage, pageLanguage, siteLanguage } from '@shared/languages';
import { TEXT_LIMITS } from '@shared/text-limits';
import { localStudentName, studentModel, type LocalStudent } from '@shared/ai-students';
import {
  AI_OFF_MESSAGE,
  describeInstruction,
  describerPlan,
  NEARBY_TEXT_LIMIT,
  parseDescription,
  unavailableMessages,
  type Describer,
  type DescriberFacts,
  type Unavailable
} from '@agent/describe-image';
import { readImage } from '@agent/read-image';
import { modelInfo } from '@agent/models';
import { leavesComputer, PROVIDER_LABELS, providerLabel } from '@shared/turn-model';
import type { AgentModelAdapter } from '@agent/types';
import type { ModelCopyResult } from './project/media-client';

/** A library image to describe, and what is sent with it. */
export interface DescribeTarget {
  /** The project's folder. */
  dir: string;
  asset: AssetRecord;
  /** The language to write in. */
  language: string;
  pageTitle?: string;
  nearbyText?: string;
}

/** What the service needs, `L` being the local server as one reading of Settings names it (the address, key and model). */
export interface DescriberDeps<L = unknown> {
  /** Whether AI features are on: read at once, so a request asked for after they go off is never admitted. */
  aiOn(): boolean;
  /**
   * One reading of the AI setup, and the local server as that reading names it: a local model is opened on that very
   * server, so a server chosen meanwhile is never sent a picture meant for another.
   */
  facts(): Promise<{ facts: DescriberFacts; local: L }>;
  /** The provider's key, or null when it has none. Rejects when the saved keys can't be read. */
  key(provider: FrontierProvider): Promise<string | null>;
  /** A provider's adapter for `model`, or why it can't be made (its SDK failing to load). */
  openHosted(provider: FrontierProvider, key: string, model: string): Promise<{ adapter: AgentModelAdapter } | { error: string }>;
  /** `local`'s adapter for `model` ('' for its first) once the server has answered, or why it can't be reached. */
  openLocal(model: string, local: L, signal: AbortSignal): Promise<{ adapter: AgentModelAdapter; model: string } | { error: string }>;
  /** The picture's small copy, made in the media worker (assets.ts modelCopyOfLibraryImage). */
  copy(dir: string, asset: AssetRecord, signal: AbortSignal): Promise<ModelCopyResult>;
  /** Null when a request may go to a model now, or why it may not (a test's request cap): asked just before each one. */
  admit(): string | null;
  /** A directly loaded model that can describe images. It has no server or provider key. */
  device?(): { target: LocalStudent; adapter: AgentModelAdapter } | null;
}

/** What a description is told by its caller: its ID (an editor request), a signal of its own, and whether its project is still the one open. */
export interface DescribeOptions {
  requestId?: string;
  /** Describe with this model alone, on this server for a local one: the one a bulk run named before it started. Never another. */
  route?: DescriberRoute;
  signal?: AbortSignal;
  current?: () => boolean;
}

/**
 * The models to describe with, in order, instead of planning from Settings now (#4267): the assistant's are those of the
 * chat the request goes to, which its model was told, so Settings changed since never send the picture anywhere else.
 * `local` reads the local server as Settings name it once the description is under way (so a server withdrawn from then
 * on stops it), or null when it is no longer the one named.
 */
export interface PinnedDescriber<L = unknown> {
  tries: Describer[];
  local: () => Promise<L | null>;
}

/** What a description says when Settings changed since its caller named where it would go (#4267). */
export const SETTINGS_CHANGED =
  'The AI settings changed after this request started, so the picture was not sent. Describe it in a new message.';

const CANCELLED: DescribeImageResult = { ok: false, reason: 'cancelled', message: 'Canceled' };
/** A run's model is no longer the one Settings describe with: nothing is sent to another. */
/** A choice of model stopped before it was made (AI turned off, the project closing). */
const STOPPED: DescriberChoice = { ok: false, unavailable: 'ai-off', message: 'Stopped before a model was chosen.' };
const CHANGED: Unavailable = { unavailable: 'no-vision-model', message: unavailableMessages.changed };

/**
 * What an editor's request names, read from the project open now: an image of the library, the page it is placed on
 * and the context sent with it, each kept within its limit. A string saying what is wrong when the request names none.
 */
export function describeTarget(state: ProjectState, dir: string, raw: unknown): DescribeTarget | string {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof DescribeImageRequest, unknown>>;
  const assets = state.assets.assets;
  const asset = typeof r.assetId === 'string' && Object.hasOwn(assets, r.assetId) ? assets[r.assetId] : undefined;
  if (asset?.kind !== 'image') return 'That image is no longer in the library.';
  let page: ProjectState['pages'][string] | undefined;
  if (r.pageId !== undefined) {
    if (r.collectionId !== undefined || r.entryId !== undefined) return 'Name a page or a collection, not both.';
    page = typeof r.pageId === 'string' && Object.hasOwn(state.pages, r.pageId) ? state.pages[r.pageId] : undefined;
    if (!page) return 'That page is no longer in the project.';
  }
  const collections = state.collections ?? {};
  let collection: NonNullable<ProjectState['collections']>[string] | undefined;
  let entry: { title: string } | undefined;
  if (r.collectionId !== undefined || r.entryId !== undefined) {
    collection = typeof r.collectionId === 'string' && Object.hasOwn(collections, r.collectionId) ? collections[r.collectionId] : undefined;
    if (!collection) return 'That collection is no longer in the project.';
    if (r.entryId !== undefined) {
      entry = typeof r.entryId === 'string' && Object.hasOwn(collection.entries, r.entryId) ? collection.entries[r.entryId] : undefined;
      if (!entry) return 'That entry is no longer in the project.';
    }
  }
  const context = (r.context && typeof r.context === 'object' ? r.context : {}) as { pageTitle?: unknown; nearbyText?: unknown };
  const text = (v: unknown, limit: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, limit).trim() : '');
  const pageTitle = text(context.pageTitle ?? page?.title ?? entry?.title, TEXT_LIMITS.pageTitle);
  const nearbyText = text(context.nearbyText, NEARBY_TEXT_LIMIT);
  return {
    dir,
    asset,
    language: page
      ? pageLanguage(state.site, page)
      : collection
        ? collectionLanguage(state, collection.settings)
        : siteLanguage(state.site),
    ...(pageTitle ? { pageTitle } : {}),
    ...(nearbyText ? { nearbyText } : {})
  };
}

/** A request's route (#4266): undefined when it names none, null when what it names is no model Builder knows. */
export function describeRoute(raw: unknown): DescriberRoute | null | undefined {
  if (raw === undefined) return undefined;
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof DescriberRoute, unknown>>;
  if (typeof r.provider !== 'string' || !Object.hasOwn(PROVIDER_LABELS, r.provider) || typeof r.model !== 'string') return null;
  if (r.server !== undefined && typeof r.server !== 'string') return null;
  return { provider: r.provider as ProviderId, model: r.model, ...(typeof r.server === 'string' ? { server: r.server } : {}) };
}

export type ImageDescriber = ReturnType<typeof createImageDescriber>;

export function createImageDescriber<L>(deps: DescriberDeps<L>) {
  /** Descriptions under way, each with the provider it has reached for (null before it has chosen). */
  const running = new Map<AbortController, { provider: ProviderId | null }>();
  /** The editor's requests under way, by their IDs. */
  const byRequest = new Map<string, AbortController>();
  /** Providers whose key is being changed: none of their keys is read meanwhile. */
  const changing = new Map<ProviderId, number>();
  /**
   * How many times each provider has been withdrawn (its key removed, a local server's permission taken back): what a
   * description read of it before then (a key, a server's address) is never used after.
   */
  const revoked = new Map<ProviderId, number>();

  const stopWhere = (match: (provider: ProviderId | null) => boolean) => {
    for (const [ctl, at] of running) if (match(at.provider)) ctl.abort();
  };

  /**
   * Open the first model of `plan` that can take a picture now, or say why none can. A local model is kept only if it
   * says it sees pictures; a provider only with its key. Nothing is sent.
   */
  async function open(
    tries: readonly Describer[],
    local: L,
    signal: AbortSignal,
    withdrawn: (provider: ProviderId) => boolean,
    at: { provider: ProviderId | null },
    from = 0
  ): Promise<
    | { ok: true; index: number; provider: ProviderId; opened: { adapter: AgentModelAdapter; model: string } }
    | { ok: false; result: DescribeImageResult }
    | { ok: false; last: Unavailable | null }
  > {
    let last: Unavailable | null = null;
    for (let index = from; index < tries.length; index++) {
      const t = tries[index];
      at.provider = t.provider;
      if (t.provider === 'local') {
        // The server, and its key, as Settings were read: never once either has been withdrawn since.
        if (withdrawn('local')) return { ok: false, result: CANCELLED };
        const device = t.onDevice && deps.device?.();
        const made = t.onDevice
          ? device?.target === t.onDevice && t.model === studentModel(t.onDevice)
            ? { adapter: device.adapter, model: t.model }
            : { error: SETTINGS_CHANGED }
          : await deps.openLocal(t.model, local, signal);
        if (signal.aborted) return { ok: false, result: CANCELLED };
        if ('error' in made) {
          last = { unavailable: 'local-unavailable', message: made.error };
          continue;
        }
        if (!made.adapter.capabilities().vision) {
          last = { unavailable: 'local-no-vision', message: unavailableMessages.localNoVision(made.model) };
          continue;
        }
        return { ok: true, index, provider: 'local', opened: made };
      }
      const provider = t.provider;
      let key: string | null;
      try {
        key = withdrawn(provider) ? null : await deps.key(provider);
      } catch (e) {
        if (signal.aborted) return { ok: false, result: CANCELLED };
        last = { unavailable: 'keys-unreadable', message: e instanceof Error ? e.message : String(e) };
        continue;
      }
      if (signal.aborted) return { ok: false, result: CANCELLED };
      if (!key || withdrawn(provider)) {
        last = { unavailable: 'no-key', message: unavailableMessages.noKey(provider) };
        continue;
      }
      const made = await deps.openHosted(provider, key, t.model);
      if (signal.aborted) return { ok: false, result: CANCELLED };
      if ('error' in made) return { ok: false, result: { ok: false, reason: 'failed', message: made.error } };
      return { ok: true, index, provider, opened: { adapter: made.adapter, model: t.model } };
    }
    return { ok: false, last };
  }

  /**
   * The models to try for a request: `route` keeps the one a bulk run named alone, on the server it named for a local
   * model, so its pictures never go anywhere the author wasn't told of.
   */
  function planFor(facts: DescriberFacts, route?: DescriberRoute): ReturnType<typeof describerPlan> {
    const plan = describerPlan(facts, facts.on ? deps.device?.()?.target : undefined);
    if ('unavailable' in plan || !route) return plan;
    const tries = plan.tries.filter((t) => {
      if (t.provider !== route.provider) return false;
      if (t.provider !== 'local') return !route.server;
      if (t.onDevice) return route.server === undefined && t.model === route.model;
      return !!route.server && route.server === facts.local.server;
    });
    if (tries.length) return { tries };
    return CHANGED;
  }

  async function run(
    target: DescribeTarget,
    ctl: AbortController,
    at: { provider: ProviderId | null },
    current: () => boolean,
    revokedAt: ReadonlyMap<ProviderId, number>,
    route?: DescriberRoute,
    pinned?: PinnedDescriber<L>
  ): Promise<DescribeImageResult> {
    const signal = ctl.signal;
    /** Whether `provider` has been withdrawn since this description was asked for, or its key is being removed now. */
    const withdrawn = (provider: ProviderId) =>
      (changing.get(provider) ?? 0) > 0 || (revoked.get(provider) ?? 0) !== (revokedAt.get(provider) ?? 0);
    // A pinned description (#4267) never plans from Settings: its models are the ones its caller named, and the local
    // server is read now, once this description is registered, so one withdrawn from here on stops it.
    const read = pinned ? null : await deps.facts();
    if (signal.aborted) return CANCELLED;
    const plan: ReturnType<typeof describerPlan> = pinned ? { tries: pinned.tries } : planFor(read!.facts, route);
    if ('unavailable' in plan) return { ok: false as const, reason: 'unavailable' as const, ...plan };
    const pinnedLocal = pinned ? await pinned.local() : null;
    if (signal.aborted) return CANCELLED;
    if (pinned && pinnedLocal === null) return { ok: false as const, reason: 'failed' as const, message: SETTINGS_CHANGED };
    const local = pinned ? (pinnedLocal as L) : read!.local;
    // The copy is made while a model is opened: it is needed whichever one takes it.
    const copying = deps.copy(target.dir, target.asset, signal);
    const instruction = describeInstruction(target);
    let last: Unavailable | null = null;
    for (let from = 0; from < plan.tries.length;) {
      const found = await open(plan.tries, local, signal, withdrawn, at, from);
      if (!found.ok) {
        if ('result' in found) return found.result;
        last = found.last ?? last;
        break;
      }
      from = found.index + 1;
      const { provider, opened } = found;
      // A local server now serving another model than the one named: nothing goes to it.
      if (route && opened.model !== route.model) return { ok: false as const, reason: 'unavailable' as const, ...CHANGED };
      const copy = await copying;
      if (signal.aborted) return CANCELLED;
      if (!copy.ok)
        return {
          ok: false as const,
          reason: 'image' as const,
          message: copy.changed
            ? 'This image’s file has changed since it was added to Assets, so it wasn’t described. Replace the image in Assets with the new file first.'
            : copy.unreadable
              ? 'This image’s file can’t be read as a picture, so it wasn’t described.'
              : 'This image’s file could not be read, so it wasn’t described.'
        };
      // The last moment anything can stop it: after this the request is sent.
      if (withdrawn(provider) || !current()) return CANCELLED;
      const refused = deps.admit();
      if (refused) return { ok: false as const, reason: 'failed' as const, message: refused };
      const reading = await readImage(
        { ...opened, provider },
        { instruction, image: { mediaType: copy.copy.mime, data: copy.copy.data.toString('base64') } },
        signal
      );
      if (signal.aborted || !current()) return CANCELLED;
      if (!reading.ok && reading.reason === 'no-vision') {
        // A local server that would not take the picture: the next model may.
        last = { unavailable: provider === 'local' ? 'local-no-vision' : 'no-vision-model', message: reading.message };
        continue;
      }
      if (!reading.ok) return { ok: false as const, reason: 'failed' as const, message: reading.message };
      const parsed = parseDescription(reading.text);
      if (!parsed.ok) return { ok: false as const, reason: 'failed' as const, message: parsed.message };
      return { ok: true as const, description: parsed.description, by: { provider, model: opened.model } };
    }
    // The author's own provider's reason says what to change; otherwise, why the last model tried could not describe it.
    return { ok: false as const, reason: 'unavailable' as const, ...(('otherwise' in plan && plan.otherwise) || last!) };
  }

  return {
    /**
     * Describe `target`'s picture. `requestId` names an editor's request, for cancel; `signal` stops it from the caller's
     * side; `current` is asked before the picture is sent and once the answer is back, and false (the project closed or
     * another opened) cancels it. Never rejects.
     */
    async describe(target: DescribeTarget, opts: DescribeOptions & { pinned?: PinnedDescriber<L> } = {}): Promise<DescribeImageResult> {
      if (!deps.aiOn()) return { ok: false, reason: 'unavailable', unavailable: 'ai-off', message: AI_OFF_MESSAGE };
      const { requestId } = opts;
      if (requestId !== undefined && byRequest.has(requestId))
        return { ok: false, reason: 'failed', message: 'A description with this ID is already under way.' };
      const ctl = new AbortController();
      const at = { provider: null as ProviderId | null };
      running.set(ctl, at);
      // A provider whose key is being removed as this is asked for never counts as still there, even once the removal
      // is saved: what this description reads of it (Settings, read next) may be from before.
      const revokedAt = new Map(revoked);
      for (const [provider, n] of changing) if (n > 0) revokedAt.set(provider, -1);
      if (requestId !== undefined) byRequest.set(requestId, ctl);
      const stop = () => ctl.abort();
      if (opts.signal?.aborted) ctl.abort();
      else opts.signal?.addEventListener('abort', stop, { once: true });
      try {
        return await run(target, ctl, at, opts.current ?? (() => true), revokedAt, opts.route, opts.pinned);
      } catch (e) {
        return ctl.signal.aborted ? CANCELLED : { ok: false, reason: 'failed', message: e instanceof Error ? e.message : String(e) };
      } finally {
        opts.signal?.removeEventListener('abort', stop);
        running.delete(ctl);
        if (requestId !== undefined && byRequest.get(requestId) === ctl) byRequest.delete(requestId);
        // A copy still waiting for the worker is not made for nothing.
        ctl.abort();
      }
    },
    /**
     * The model that would describe a picture now, and its provider (#4266), opened as a description would open it
     * (a local model asked whether it sees pictures, a provider's key read) but sent nothing; or why none would.
     */
    async choose(): Promise<DescriberChoice> {
      if (!deps.aiOn()) return { ok: false, unavailable: 'ai-off', message: AI_OFF_MESSAGE };
      const ctl = new AbortController();
      const at = { provider: null as ProviderId | null };
      running.set(ctl, at);
      const revokedAt = new Map(revoked);
      const withdrawn = (provider: ProviderId) =>
        (changing.get(provider) ?? 0) > 0 || (revoked.get(provider) ?? 0) !== (revokedAt.get(provider) ?? 0);
      try {
        const { facts, local } = await deps.facts();
        if (ctl.signal.aborted) return STOPPED;
        const plan = planFor(facts);
        if ('unavailable' in plan) return { ok: false, ...plan };
        const found = await open(plan.tries, local, ctl.signal, withdrawn, at);
        if (found.ok) {
          const { provider } = found;
          const model = found.opened.model;
          const chosen = plan.tries[found.index];
          const device = chosen.provider === 'local' ? chosen.onDevice : undefined;
          const server = provider === 'local' && !device ? facts.local.server : null;
          return {
            ok: true,
            provider,
            model,
            ...(server ? { server } : {}),
            label: device ? localStudentName(device) : modelInfo(provider, model).label || model,
            providerName: providerLabel(provider, server),
            leaves: leavesComputer({ provider, localServer: server })
          };
        }
        if ('result' in found)
          return found.result.ok || found.result.reason === 'cancelled'
            ? STOPPED
            : { ok: false, unavailable: 'no-vision-model', message: found.result.message };
        return { ok: false, ...(plan.otherwise ?? found.last!) };
      } catch (e) {
        return { ok: false, unavailable: 'no-vision-model', message: e instanceof Error ? e.message : String(e) };
      } finally {
        running.delete(ctl);
        ctl.abort();
      }
    },
    /** Cancel the editor's request with this ID; false when it is not under way. */
    cancel(requestId: string): boolean {
      const ctl = byRequest.get(requestId);
      ctl?.abort();
      return !!ctl;
    },
    /** Stop every description (AI features turned off, a test's time used up, the project closing or another opening). */
    stopAll() {
      stopWhere(() => true);
    },
    /**
     * `provider` is withdrawn (a remote local server no longer allowed, say): every description that reached for it
     * stops, and none asked for before now reaches for it later with what it read of it then.
     */
    stopProvider(provider: ProviderId) {
      revoked.set(provider, (revoked.get(provider) ?? 0) + 1);
      stopWhere((p) => p === provider);
    },
    /**
     * `provider`'s key is being changed (removed, or a local server's replaced): every description that reached for it
     * stops, and none reads it until the returned function is called once the change has been saved (or failed). A key
     * read before is never used, nor anything read with it.
     */
    changingKey(provider: ProviderId): () => void {
      changing.set(provider, (changing.get(provider) ?? 0) + 1);
      revoked.set(provider, (revoked.get(provider) ?? 0) + 1);
      stopWhere((p) => p === provider);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const n = (changing.get(provider) ?? 1) - 1;
        if (n > 0) changing.set(provider, n);
        else changing.delete(provider);
      };
    },
    /** How many descriptions are under way. */
    get running() {
      return running.size;
    }
  };
}
