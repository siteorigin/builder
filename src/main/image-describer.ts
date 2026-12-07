/**
 * Describing a library image for its alt text with a lightweight vision model (#4262), for the editor and for the main
 * process's own background work alike. It chooses the model (agent/describe-image.ts), has the media worker make a
 * small copy of the picture, sends the copy with the instruction alone (agent/read-image.ts), and shapes the answer. It
 * never changes the project: callers write what they keep through the usual edits.
 *
 * Every description is registered the moment it is asked for, before anything is awaited, so AI features turning off,
 * a test's deadline, a provider's key being removed or the caller cancelling always stops it: nothing is sent after.
 */
import type { DescribeImageRequest, DescribeImageResult, ProviderId } from '@shared/api';
import type { FrontierProvider } from '@shared/ai-routing';
import type { AssetRecord, ProjectState } from '@shared/types';
import { pageLanguage, siteLanguage } from '@shared/languages';
import { TEXT_LIMITS } from '@shared/text-limits';
import {
  AI_OFF_MESSAGE,
  describeInstruction,
  describerPlan,
  NEARBY_TEXT_LIMIT,
  parseDescription,
  unavailableMessages,
  type DescriberFacts,
  type Unavailable
} from '@agent/describe-image';
import { readImage } from '@agent/read-image';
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

export interface DescriberDeps {
  /** Whether AI features are on: read at once, so a request asked for after they go off is never admitted. */
  aiOn(): boolean;
  /** One reading of the AI setup. */
  facts(): Promise<DescriberFacts>;
  /** The provider's key, or null when it has none. Rejects when the saved keys can't be read. */
  key(provider: FrontierProvider): Promise<string | null>;
  /** A provider's adapter for `model`, or why it can't be made (its SDK failing to load). */
  openHosted(provider: FrontierProvider, key: string, model: string): Promise<{ adapter: AgentModelAdapter } | { error: string }>;
  /** The local server's adapter for `model` ('' for its first) once it has answered, or why it can't be reached. */
  openLocal(model: string, signal: AbortSignal): Promise<{ adapter: AgentModelAdapter; model: string } | { error: string }>;
  /** The picture's small copy, made in the media worker (assets.ts modelCopyOfLibraryImage). */
  copy(dir: string, asset: AssetRecord, signal: AbortSignal): Promise<ModelCopyResult>;
  /** Null when a request may go to a model now, or why it may not (a test's request cap): asked just before each one. */
  admit(): string | null;
  /** The local models' profiles, which say which is fine-tuned for Builder (the app's own when omitted). */
  profiles?: Parameters<typeof describerPlan>[1];
}

/** What a description is told by its caller: its ID (an editor request), a signal of its own, and whether its project is still the one open. */
export interface DescribeOptions {
  requestId?: string;
  signal?: AbortSignal;
  current?: () => boolean;
}

const CANCELLED: DescribeImageResult = { ok: false, reason: 'cancelled', message: 'Canceled' };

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
    page = typeof r.pageId === 'string' && Object.hasOwn(state.pages, r.pageId) ? state.pages[r.pageId] : undefined;
    if (!page) return 'That page is no longer in the project.';
  }
  const context = (r.context && typeof r.context === 'object' ? r.context : {}) as { pageTitle?: unknown; nearbyText?: unknown };
  const text = (v: unknown, limit: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, limit).trim() : '');
  const pageTitle = text(context.pageTitle ?? page?.title, TEXT_LIMITS.pageTitle);
  const nearbyText = text(context.nearbyText, NEARBY_TEXT_LIMIT);
  return {
    dir,
    asset,
    language: page ? pageLanguage(state.site, page) : siteLanguage(state.site),
    ...(pageTitle ? { pageTitle } : {}),
    ...(nearbyText ? { nearbyText } : {})
  };
}

export type ImageDescriber = ReturnType<typeof createImageDescriber>;

export function createImageDescriber(deps: DescriberDeps) {
  /** Descriptions under way, each with the provider it has reached for (null before it has chosen). */
  const running = new Map<AbortController, { provider: ProviderId | null }>();
  /** The editor's requests under way, by their IDs. */
  const byRequest = new Map<string, AbortController>();
  /** Providers whose key is being removed: none of their keys is read meanwhile. */
  const removing = new Map<ProviderId, number>();
  /** How many times each provider's key has been removed: a key read before a removal is not used after it. */
  const removals = new Map<ProviderId, number>();

  const stopWhere = (match: (provider: ProviderId | null) => boolean) => {
    for (const [ctl, at] of running) if (match(at.provider)) ctl.abort();
  };

  async function run(target: DescribeTarget, ctl: AbortController, at: { provider: ProviderId | null }, current: () => boolean) {
    const signal = ctl.signal;
    const facts = await deps.facts();
    if (signal.aborted) return CANCELLED;
    const plan = describerPlan(facts, deps.profiles);
    if ('unavailable' in plan) return { ok: false as const, reason: 'unavailable' as const, ...plan };
    // The copy is made while a model is opened: it is needed whichever one takes it.
    const copying = deps.copy(target.dir, target.asset, signal);
    const instruction = describeInstruction(target);
    let last: Unavailable | null = null;
    for (const t of plan.tries) {
      at.provider = t.provider;
      let opened: { adapter: AgentModelAdapter; model: string };
      /** Whether the key this model was opened with has been removed since. */
      let keyRemoved = () => false;
      if (t.provider === 'local') {
        const made = await deps.openLocal(t.model, signal);
        if (signal.aborted) return CANCELLED;
        if ('error' in made) {
          last = { unavailable: 'local-unavailable', message: made.error };
          continue;
        }
        if (!made.adapter.capabilities().vision) {
          last = { unavailable: 'local-no-vision', message: unavailableMessages.localNoVision(made.model) };
          continue;
        }
        opened = made;
      } else {
        const provider = t.provider;
        const removed = removals.get(provider) ?? 0;
        keyRemoved = () => (removing.get(provider) ?? 0) > 0 || (removals.get(provider) ?? 0) !== removed;
        let key: string | null;
        try {
          key = keyRemoved() ? null : await deps.key(provider);
        } catch (e) {
          if (signal.aborted) return CANCELLED;
          last = { unavailable: 'keys-unreadable', message: e instanceof Error ? e.message : String(e) };
          continue;
        }
        if (signal.aborted) return CANCELLED;
        if (!key || keyRemoved()) {
          last = { unavailable: 'no-key', message: unavailableMessages.noKey(provider) };
          continue;
        }
        const made = await deps.openHosted(provider, key, t.model);
        if (signal.aborted) return CANCELLED;
        if ('error' in made) return { ok: false as const, reason: 'failed' as const, message: made.error };
        opened = { adapter: made.adapter, model: t.model };
      }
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
      if (keyRemoved() || !current()) return CANCELLED;
      const refused = deps.admit();
      if (refused) return { ok: false as const, reason: 'failed' as const, message: refused };
      const reading = await readImage(
        { ...opened, provider: t.provider },
        { instruction, image: { mediaType: copy.copy.mime, data: copy.copy.data.toString('base64') } },
        signal
      );
      if (signal.aborted || !current()) return CANCELLED;
      if (!reading.ok && reading.reason === 'no-vision') {
        // A local server that would not take the picture: the next model may.
        last = { unavailable: t.provider === 'local' ? 'local-no-vision' : 'no-vision-model', message: reading.message };
        continue;
      }
      if (!reading.ok) return { ok: false as const, reason: 'failed' as const, message: reading.message };
      const parsed = parseDescription(reading.text);
      if (!parsed.ok) return { ok: false as const, reason: 'failed' as const, message: parsed.message };
      return { ok: true as const, description: parsed.description, by: { provider: t.provider, model: opened.model } };
    }
    return { ok: false as const, reason: 'unavailable' as const, ...last! };
  }

  return {
    /**
     * Describe `target`'s picture. `requestId` names an editor's request, for cancel; `signal` stops it from the caller's
     * side; `current` is asked before the picture is sent and once the answer is back, and false (the project closed or
     * another opened) cancels it. Never rejects.
     */
    async describe(target: DescribeTarget, opts: DescribeOptions = {}): Promise<DescribeImageResult> {
      if (!deps.aiOn()) return { ok: false, reason: 'unavailable', unavailable: 'ai-off', message: AI_OFF_MESSAGE };
      const { requestId } = opts;
      if (requestId !== undefined && byRequest.has(requestId))
        return { ok: false, reason: 'failed', message: 'A description with this ID is already under way.' };
      const ctl = new AbortController();
      const at = { provider: null as ProviderId | null };
      running.set(ctl, at);
      if (requestId !== undefined) byRequest.set(requestId, ctl);
      const stop = () => ctl.abort();
      if (opts.signal?.aborted) ctl.abort();
      else opts.signal?.addEventListener('abort', stop, { once: true });
      try {
        return await run(target, ctl, at, opts.current ?? (() => true));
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
    /** Cancel the editor's request with this ID; false when it is not under way. */
    cancel(requestId: string): boolean {
      const ctl = byRequest.get(requestId);
      ctl?.abort();
      return !!ctl;
    },
    /** Stop every description (AI features turned off, a test's time used up, the project closing). */
    stopAll() {
      stopWhere(() => true);
    },
    /** Stop every description that has reached for `provider` (its server no longer allowed, say). */
    stopProvider(provider: ProviderId) {
      stopWhere((p) => p === provider);
    },
    /**
     * `provider`'s key is being removed: every description that reached for it stops, and none reads it until the
     * returned function is called once the removal has been saved (or failed). A key read before is never used.
     */
    removingKey(provider: ProviderId): () => void {
      removing.set(provider, (removing.get(provider) ?? 0) + 1);
      removals.set(provider, (removals.get(provider) ?? 0) + 1);
      stopWhere((p) => p === provider);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const n = (removing.get(provider) ?? 1) - 1;
        if (n > 0) removing.set(provider, n);
        else removing.delete(provider);
      };
    },
    /** How many descriptions are under way. */
    get running() {
      return running.size;
    }
  };
}
