/**
 * On-device dictation in the main process (#4535), as the editor reaches it (BuilderApi.dictation): the models on this
 * computer (models.ts), the engine's process (process.ts), and the system's answer about the microphone. A dictation
 * starts only with a ready model and the microphone allowed, uses the tier and language in Settings when it starts,
 * and never sends audio or words anywhere but back to the editor.
 *
 * No electron import: index.ts passes the fetch, the process, the system's microphone answer and the folder reveal.
 */
import {
  DICTATION_TIER_INFO,
  isDictationTier,
  type DictationEvent,
  type DictationModelChange,
  type DictationSettings,
  type DictationStart,
  type DictationStatus,
  type DictationTier,
  type MicrophoneAccess
} from '@shared/dictation';
import { DictationModels, type ModelFetch } from './models';
import { DictationService, type DictationWorker, type EngineCheck } from './process';

export interface Microphone {
  /** The system's answer now. */
  status(): MicrophoneAccess;
  /** Ask the system (macOS asks the person once): whether the app may use the microphone. */
  ask(): Promise<boolean>;
}

export interface DictationOptions {
  /** The folder the models are kept in. */
  root: string;
  fetch: ModelFetch;
  spawn: () => DictationWorker;
  threads: number;
  /** The dictation settings now: the tier and language are all a dictation here needs. */
  settings: () => Promise<Pick<DictationSettings, 'tier' | 'language'>>;
  microphone: Microphone;
  /** Show a folder in the system's file manager. */
  reveal: (path: string) => void;
  /** Tell the editor: a model's status changed, or a session's event. */
  send: (channel: 'dictation:models', change: DictationModelChange) => void;
  sendEvent: (event: DictationEvent) => void;
  idleMs?: number;
}

export type Dictation = ReturnType<typeof createDictation>;

export function createDictation(opts: DictationOptions) {
  const models = new DictationModels({
    root: opts.root,
    fetch: opts.fetch,
    onChange: (tier, status) => opts.send('dictation:models', { tier, status })
  });
  const engine = new DictationService({ spawn: opts.spawn, emit: opts.sendEvent, threads: opts.threads, idleMs: opts.idleMs });
  /** Each tier's last download failure, kept until it is tried again or removed. */
  const failed: Partial<Record<DictationTier, string>> = {};
  /** Tiers whose files are being removed: no dictation starts with them meanwhile. */
  const removing = new Set<DictationTier>();
  /** Each tier's removals and download attempts so far: a start or a failure from before the latest one is stale. */
  const removals: Partial<Record<DictationTier, number>> = {};
  const attempts: Partial<Record<DictationTier, number>> = {};
  /** Starts asked for, and the editor's lifetimes (release): only the latest start, from the editor still there, goes on. */
  let starts = 0;
  let editor = 0;
  const tierOf = (tier: unknown) => {
    if (!isDictationTier(tier)) throw new Error('That is not a dictation model.');
    return tier;
  };

  return {
    models,
    engine,
    async status(): Promise<DictationStatus> {
      return { folder: models.root, models: await models.statuses(), failed: { ...failed }, microphone: opts.microphone.status() };
    },
    /**
     * Download a tier, or carry on with what an earlier download left. Answered at once: progress and the outcome come
     * as `dictation:models` changes, a failure with what went wrong, for the editor to offer Retry.
     */
    download(tier: unknown): void {
      const t = tierOf(tier);
      // Asked again while it runs: the same download, which says its own outcome once.
      if (models.downloading(t)) return;
      delete failed[t];
      const attempt = (attempts[t] = (attempts[t] ?? 0) + 1);
      const current = () => attempts[t] === attempt && !removing.has(t);
      void models.download(t).then(async (r) => {
        if (r.ok || r.paused || !current()) return;
        const status = await models.status(t);
        // Tried again or removed meanwhile: this failure is no longer the tier's.
        if (!current()) return;
        failed[t] = r.message;
        opts.send('dictation:models', { tier: t, status, failed: r.message });
      });
    },
    /** Cancel a tier's download, keeping what it has for Resume. */
    pause: (tier: unknown) => models.pause(tierOf(tier)),
    /** Delete a tier's files, ending the engine first when it has that tier's model loaded. */
    async remove(tier: unknown): Promise<void> {
      const t = tierOf(tier);
      removing.add(t);
      removals[t] = (removals[t] ?? 0) + 1;
      attempts[t] = (attempts[t] ?? 0) + 1;
      delete failed[t];
      try {
        // A dictation with this tier ends first, one still starting too, and the engine lets go of its files.
        await engine.releaseTier(t);
        await models.remove(t);
      } finally {
        removing.delete(t);
      }
    },
    revealFolder(): void {
      opts.reveal(models.root);
    },
    check: (): Promise<EngineCheck> => engine.check(),
    /**
     * Start a dictation with the tier and language in Settings: its session, or why it cannot start. With `previews`, it
     * also says what the stretch being spoken says so far; with `tier`, it uses that tier rather than Settings' one.
     */
    async start(options?: unknown): Promise<DictationStart> {
      const wanted = (options && typeof options === 'object' ? options : {}) as { previews?: unknown; tier?: unknown };
      const previews = wanted.previews === true;
      const mine = ++starts;
      const lifetime = editor;
      const settings = await opts.settings();
      const { language } = settings;
      const tier = isDictationTier(wanted.tier) ? wanted.tier : settings.tier;
      const removed = removals[tier] ?? 0;
      /** Given up since it was asked for (a newer start, or the editor gone): said before anything else. */
      const stopped = (): DictationStart | null =>
        mine !== starts || lifetime !== editor ? { ok: false, reason: 'stopped', message: 'Dictation was stopped.' } : null;
      /** Its model removed since it was asked for. */
      const removedSince = (): DictationStart | null =>
        removing.has(tier) || (removals[tier] ?? 0) !== removed
          ? { ok: false, reason: 'model', message: `The ${DICTATION_TIER_INFO[tier].label} dictation model was removed.` }
          : null;
      const paths = removing.has(tier) ? null : await models.paths(tier);
      const afterPaths = stopped() ?? (paths ? removedSince() : null);
      if (afterPaths) return afterPaths;
      if (!paths)
        return {
          ok: false,
          reason: 'model',
          message: `The ${DICTATION_TIER_INFO[tier].label} dictation model isn’t downloaded yet. Set it up in Settings › Dictation.`
        };
      let mic = opts.microphone.status();
      if (mic === 'not-determined') {
        mic = (await opts.microphone.ask()) ? 'granted' : 'denied';
        const asked = stopped();
        if (asked) return asked;
      }
      if (mic === 'denied' || mic === 'restricted')
        return {
          ok: false,
          reason: 'microphone',
          message: 'SiteOrigin Builder isn’t allowed to use the microphone. Allow it in your system’s privacy settings, then try again.'
        };
      // Removed while the system was asked about the microphone.
      const after = removedSince();
      if (after) return after;
      const started = await engine.start({ tier, language, paths, previews });
      return started.ok ? started : { ok: false, reason: 'engine', message: started.message };
    },
    audio: (session: unknown, samples: unknown) => {
      if (typeof session === 'number') engine.audio(session, samples);
    },
    stop: (session: unknown, mode: unknown) => {
      if (typeof session === 'number') engine.stop(session, mode === 'discard' ? 'discard' : 'finish');
    },
    /** End every dictation, and every start still on its way: the editor that asked has gone (reloaded, crashed or closed). */
    release: () => {
      editor++;
      engine.release();
    },
    /** Whether a dictation holds the microphone now: only then is the editor granted it. */
    capturing: () => engine.capturing(),
    /** Quitting: stop the download running, keeping what it has, and end the engine. */
    async dispose(): Promise<void> {
      await Promise.all([models.stop(), engine.unload()]);
    }
  };
}
