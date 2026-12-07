/**
 * The main process's side of the dictation engine (#4535): one utility process (worker.ts), started for the first
 * dictation or engine check and ended once it has had nothing to do for DICTATION_IDLE_MS, which gives back the memory
 * the model holds. One session at a time: starting another discards the one before.
 *
 * A session is reserved here before the editor opens the microphone, and the editor's session grants it the
 * microphone only while one is (`capturing`), so a capture that starts late, after its session was stopped, is refused.
 *
 * No electron import: the caller passes how to start the process, so this is tested with a stand-in.
 */
import { DICTATION_IDLE_MS, DICTATION_SAMPLE_RATE, type DictationEvent, type DictationFile, type DictationTier } from '@shared/dictation';
import type { EngineReply, EngineRequest } from './engine';

/** The engine's process as this uses it: Electron's UtilityProcess, or a stand-in in tests. */
export interface DictationWorker {
  postMessage(message: EngineRequest): void;
  on(event: 'message', listener: (message: EngineReply) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  /** A fatal error in the process (an exit follows). */
  on(event: 'error', listener: () => void): unknown;
  /** False when the process has not started yet, or has already ended. */
  kill(): boolean;
}

export interface DictationServiceOptions {
  spawn: () => DictationWorker;
  emit: (event: DictationEvent) => void;
  /** Threads Whisper decodes with. */
  threads: number;
  idleMs?: number;
  /** How long the process has to load the engine before it is given up on. */
  readyMs?: number;
}

export type EngineCheck = { ok: true } | { ok: false; message: string };

/** The most audio one message may carry: two seconds. */
const MAX_BATCH = 2 * DICTATION_SAMPLE_RATE;

interface Running {
  w: DictationWorker;
  ready: Promise<EngineCheck>;
  /** The tier whose model it has loaded, once a session has started. */
  tier: DictationTier | null;
  exited: Promise<void>;
}

export class DictationService {
  private running: Running | null = null;
  /** Why the engine cannot run on this computer, once its process has said so: never tried again this run. */
  private broken: string | null = null;
  /** The session reserved now: listening (`capturing`), loading, or finishing what was said. */
  private session: { id: number; tier: DictationTier; capturing: boolean } | null = null;
  /**
   * Sessions started in the engine whose `ended` has not been said. Each is said once, here: by the engine when a
   * session finishes, or at once when one is discarded, replaced, unloaded or lost with its process. Anything the
   * engine says of a session after that is dropped.
   */
  private open = new Set<number>();
  private sessions = 0;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private readonly idleMs: number;
  private readonly readyMs: number;

  constructor(private readonly opts: DictationServiceOptions) {
    this.idleMs = opts.idleMs ?? DICTATION_IDLE_MS;
    this.readyMs = opts.readyMs ?? 30_000;
  }

  /** Whether a session holds the microphone now: the editor's session grants it only then. */
  capturing(): boolean {
    return !!this.session?.capturing;
  }

  /** Whether the engine's process is running (its model loaded or loading). */
  loaded(): boolean {
    return !!this.running;
  }

  /** Whether the engine can run on this computer: its process starts and loads sherpa-onnx. */
  async check(): Promise<EngineCheck> {
    if (this.broken) return { ok: false, message: this.broken };
    let r: Running;
    try {
      r = this.ensure();
    } catch (e) {
      return { ok: false, message: `Dictation couldn’t start: ${(e as Error)?.message ?? e}` };
    }
    const result = await r.ready;
    if (!this.session) this.arm();
    return result;
  }

  /** Reserve a session for `tier`'s model at `paths`, and start the engine listening for it. */
  async start(s: {
    tier: DictationTier;
    language: string;
    paths: Record<DictationFile['role'], string>;
    previews?: boolean;
  }): Promise<{ ok: true; session: number } | { ok: false; message: string }> {
    if (this.session) this.stop(this.session.id, 'discard');
    const id = ++this.sessions;
    this.session = { id, tier: s.tier, capturing: true };
    this.disarm();
    if (this.broken) return this.refuse(id, this.broken);
    let r: Running;
    try {
      r = this.ensure();
    } catch (e) {
      return this.refuse(id, `Dictation couldn’t start: ${(e as Error)?.message ?? e}`);
    }
    const ready = await r.ready;
    // Stopped, replaced by another, or lost with its process, while the engine loaded.
    if (this.session?.id !== id) return { ok: false, message: ready.ok ? 'Dictation was stopped.' : ready.message };
    if (!ready.ok) return this.refuse(id, ready.message);
    if (this.running !== r) return this.refuse(id, 'Dictation stopped unexpectedly. Try again.');
    r.tier = s.tier;
    this.open.add(id);
    r.w.postMessage({
      type: 'start',
      session: id,
      tier: s.tier,
      language: s.language,
      paths: s.paths,
      threads: this.opts.threads,
      previews: !!s.previews
    });
    return { ok: true, session: id };
  }

  private refuse(id: number, message: string): { ok: false; message: string } {
    if (this.session?.id === id) this.session = null;
    if (this.running) this.arm();
    return { ok: false, message };
  }

  /** A batch of the session's 16 kHz audio. Anything else, or for another session, is dropped. */
  audio(session: number, samples: unknown): void {
    if (this.session?.id !== session || !this.session.capturing || !this.running || !this.open.has(session)) return;
    if (!(samples instanceof Float32Array) || !samples.length || samples.length > MAX_BATCH) return;
    this.running.w.postMessage({ type: 'audio', session, samples });
  }

  /**
   * Stop a session: `finish` decodes what was said and then ends it, `discard` ends it at once, a finishing one too.
   * Its `ended` event comes either way, and the microphone is no longer granted from now.
   */
  stop(session: number, mode: 'finish' | 'discard'): void {
    const current = this.session?.id === session ? this.session : null;
    if (!current && !this.open.has(session)) return;
    if (current) current.capturing = false;
    if (mode === 'finish' && current && this.open.has(session)) {
      this.running?.w.postMessage({ type: 'finish', session });
      return;
    }
    // Discarded, or stopped before the engine had started it.
    if (current) this.session = null;
    if (this.open.has(session)) this.running?.w.postMessage({ type: 'discard', session });
    this.said(session);
    this.arm();
  }

  /** End every session, any start still loading too: the editor that started them has gone. */
  release(): void {
    if (this.session) this.stop(this.session.id, 'discard');
    for (const id of [...this.open]) this.stop(id, 'discard');
  }

  /**
   * Before `tier`'s files are removed: end a session using them, a start still loading included, and the engine's
   * process when it has that tier's model loaded, resolved once it has gone.
   */
  async releaseTier(tier: DictationTier): Promise<void> {
    if (this.session?.tier === tier) this.stop(this.session.id, 'discard');
    await this.unload(tier);
  }

  /**
   * End the engine's process now (and any session with it), resolved once it has gone: before its model's files are
   * removed, which a running process may hold open, or when the app quits. With `tier`, only when that tier is loaded.
   */
  async unload(tier?: DictationTier): Promise<void> {
    const r = this.running;
    if (!r || (tier && r.tier !== tier)) return;
    this.session = null;
    const killed = this.end(r);
    for (const id of [...this.open]) this.said(id);
    if (killed) await r.exited;
  }

  /** Say a session's `ended`, once. */
  private said(session: number, error?: string): void {
    if (!this.open.delete(session)) return;
    this.opts.emit(error ? { session, type: 'ended', error } : { session, type: 'ended' });
  }

  /** End `r`'s process, if it is still the one running: whether it was running to be ended. */
  private end(r: Running): boolean {
    if (this.running !== r) return false;
    this.running = null;
    this.disarm();
    try {
      return r.w.kill();
    } catch {
      return false;
    }
  }

  private ensure(): Running {
    if (this.running) return this.running;
    const w = this.opts.spawn();
    let settle: (r: EngineCheck) => void = () => {};
    const ready = new Promise<EngineCheck>((resolve) => (settle = resolve));
    let exited: () => void = () => {};
    const r: Running = { w, ready, tier: null, exited: new Promise<void>((resolve) => (exited = resolve)) };
    this.running = r;
    // A start waiting on it is answered with why; the process alone is ended.
    const timer = setTimeout(() => {
      settle({ ok: false, message: 'Dictation took too long to start. Try again.' });
      this.end(r);
    }, this.readyMs);
    timer.unref?.();
    w.on('message', (m) => {
      if (m.type === 'ready') {
        clearTimeout(timer);
        settle({ ok: true });
      } else if (m.type === 'failed') {
        clearTimeout(timer);
        this.broken = `Dictation can’t run on this computer: ${m.message}`;
        settle({ ok: false, message: this.broken });
        this.end(r);
      } else if (m.type === 'event' && this.running === r && this.open.has(m.event.session)) {
        const e = m.event;
        if (e.type !== 'ended') return this.opts.emit(e);
        if (this.session?.id === e.session) this.session = null;
        this.said(e.session, e.error);
        this.arm();
      }
    });
    const gone = () => {
      clearTimeout(timer);
      exited();
      settle({ ok: false, message: 'Dictation stopped unexpectedly. Try again.' });
      if (this.running !== r) return;
      this.running = null;
      this.disarm();
      this.session = null;
      for (const id of [...this.open]) this.said(id, 'Dictation stopped unexpectedly. Try again.');
    };
    w.on('exit', gone);
    // Unhandled, an 'error' event would be thrown in the main process.
    w.on('error', () => {
      try {
        w.kill();
      } catch {
        // Already gone.
      }
      gone();
    });
    return r;
  }

  /** Unload the engine once it has been idle for idleMs. */
  private arm(): void {
    this.disarm();
    if (!this.running || this.session) return;
    this.idle = setTimeout(() => {
      this.idle = null;
      if (!this.session) void this.unload();
    }, this.idleMs);
    this.idle.unref?.();
  }

  private disarm(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
  }
}
