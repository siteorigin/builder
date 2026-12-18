import type { LocalStudent } from '@shared/ai-students';
import type {
  EditorMemory,
  EditorBackend,
  EditorModelAction,
  EditorModelInfo,
  EditorModelPlatform,
  EditorModelStatus
} from '@shared/editor-models';
import type { DeviceModels } from '../on-device';
import { editorPlan, type EditorPlan } from './catalogue';
import { EditorFileError, fileFailure, type EditorFiles } from './files';
import { recommendEditor } from './memory';
import type { LoadedEditor } from './runtime';

interface Dependencies {
  platform: EditorModelPlatform | null;
  memory: () => EditorMemory;
  downloads: boolean;
  busy: () => boolean;
  files: Pick<EditorFiles, 'inspect' | 'install' | 'remove' | 'retireOlder'>;
  device: DeviceModels;
  create: (plan: EditorPlan, backend: (value: EditorBackend | undefined) => void, unavailable: (error: unknown) => void) => LoadedEditor;
  emit: (snapshot: EditorModelStatus) => void;
}
type Job = { target: LocalStudent; stop: AbortController; done: Promise<void> };
type Active = { target: LocalStudent; runtime: LoadedEditor; detach: () => void };

/** Owns the installation queue, activation and lifetime of Studio's editor-only
 * device. Starting or stopping it never opens a remote model or changes a chat. */
export class EditorModelService {
  private sequence = 0;
  private readonly items = new Map<LocalStudent, EditorModelInfo>();
  private current?: Active;
  private job?: Job;
  private selected: LocalStudent | null = null;
  private enabled = false;
  // An off request must be visible even while the queue is waiting for a switch.
  private wanted = false;
  private closing = false;
  private readonly initial: Promise<void>;
  private operations = Promise.resolve();
  constructor(private readonly deps: Dependencies) {
    this.initial = this.scan();
  }

  private async scan() {
    if (!this.deps.platform) return;
    for (const target of ['local-2b', 'local-0.8b'] as const) {
      const plan = editorPlan(this.deps.platform, target);
      const row: EditorModelInfo = { target, version: plan.version, bytes: plan.bytes, received: 0, phase: 'available' };
      await this.refresh(plan, row);
      this.items.set(target, row);
    }
  }
  private async refresh(plan: EditorPlan, row: EditorModelInfo) {
    delete row.canReload;
    try {
      const disk = await this.deps.files.inspect(plan);
      row.received = disk.received;
      row.phase = disk.installed ? 'installed' : disk.received ? 'paused' : disk.update ? 'update' : 'available';
      delete row.error;
    } catch (e) {
      row.phase = 'error';
      row.error = fileFailure(e);
    }
  }
  private snapshot(): EditorModelStatus {
    const { platform, downloads } = this.deps;
    const memory = this.deps.memory();
    return {
      platform,
      memory,
      recommended: recommendEditor(memory),
      downloads,
      sequence: this.sequence,
      active: this.current?.target ?? null,
      models: [...this.items.values()].map((item) => ({ ...item })),
      ...(!platform
        ? {
            unavailable:
              'Offline editing requires an Apple silicon Mac with macOS 14 or later, 64-bit Windows on x64, or x64 Linux with glibc 2.34 or later.'
          }
        : {})
    };
  }
  async status() {
    await this.initial;
    return this.snapshot();
  }
  private publish() {
    if (this.closing) return;
    this.sequence++;
    this.deps.emit(this.snapshot());
  }
  private order(op: () => Promise<void>) {
    const next = this.operations.then(async () => {
      await this.initial;
      if (!this.closing) await op();
    });
    this.operations = next.catch(() => {});
    return next;
  }
  private async drop() {
    const active = this.current;
    if (!active) return;
    this.current = undefined;
    active.detach();
    const row = this.items.get(active.target)!;
    row.phase = 'installed';
    // Said as it detaches, not once its process has gone: what it was writing is refused from now on.
    this.publish();
    await active.runtime.close();
    delete row.inMemory;
  }
  private async cancel() {
    const job = this.job;
    if (!job) return;
    job.stop.abort();
    await job.done;
  }

  private requireIdle() {
    if (this.deps.busy()) throw new Error('Wait for the current request to finish before changing the offline model.');
  }

  /** Only commit a change from a working local model once its replacement
   * starts. Release the first engine before loading the next, then re-open
   * the previous choice from disk on cancellation or failure. */
  async switchSize(target: LocalStudent | null) {
    let ready = false;
    await this.order(async () => {
      const previous = this.current?.target;
      if (target === null) {
        // Detach while still idle. Waiting for the preference write first would admit a new local request.
        if (previous) this.requireIdle();
        this.selected = null;
        await Promise.all([this.drop(), this.cancel()]);
        this.publish();
        ready = true;
        return;
      }
      if (!previous || previous === target) {
        ready = true;
        return;
      }
      this.requireIdle();
      const row = this.items.get(target);
      if (!row || (row.phase !== 'installed' && !row.canReload) || this.job) return;
      await this.drop();
      if (this.closing || !this.wanted) return;
      this.selected = target;
      await this.start(target, false)?.done;
      ready = this.current?.target === target && this.wanted && !this.closing;
      if (!ready) {
        this.selected = previous;
        if (this.wanted && !this.closing) this.start(previous, false);
      }
    });
    return ready;
  }

  /** Follow the preference even if files are missing. Rendering a pinned but
   * unavailable model is safer than silently switching a chat to the network. */
  sync(enabled: boolean, selected: LocalStudent | null, mode: 'restore' | 'activate' = 'activate') {
    this.wanted = enabled;
    if (!enabled) this.job?.stop.abort();
    return this.order(async () => {
      if (this.enabled === enabled && this.selected === selected) return;
      this.enabled = enabled;
      this.selected = selected;
      if (!enabled || this.current?.target !== selected) {
        await this.cancel();
        await this.drop();
      }
      const next = selected && this.items.get(selected);
      if (enabled && selected && (next?.phase === 'installed' || next?.canReload)) this.start(selected, false, mode);
      this.publish();
    });
  }

  async act(target: LocalStudent, action: EditorModelAction) {
    // A switch waits inside the queue. Cancel its load before queuing the acknowledgement.
    if (action === 'pause' && this.job?.target === target) this.job.stop.abort();
    await this.order(async () => {
      const row = this.items.get(target);
      if (!this.deps.platform || !row) return;
      if (action === 'unload') {
        if (this.current?.target === target) {
          this.requireIdle();
          await this.current.runtime.unload();
        }
        return;
      }
      if (action === 'pause' || action === 'remove') {
        if (this.job?.target === target) await this.cancel();
        if (action === 'remove') {
          if (this.current?.target === target) {
            this.requireIdle();
            await this.drop();
          }
          try {
            await this.deps.files.remove(editorPlan(this.deps.platform, target));
            Object.assign(row, { received: 0, phase: 'available' });
            delete row.backend;
            delete row.canReload;
            delete row.error;
          } catch (e) {
            row.phase = 'error';
            row.error = fileFailure(e);
          }
        }
        this.publish();
        return;
      }
      if (!this.enabled || this.current?.target === target || this.job?.target === target) return;
      if (action === 'reload' && target !== this.selected) return;
      if (action === 'download' && (!this.deps.downloads || row.phase === 'installed')) return;
      await this.cancel();
      this.start(target, action === 'download');
    });
    return this.status();
  }
  private start(target: LocalStudent, download: boolean, mode: 'restore' | 'activate' = 'activate') {
    if (this.closing) return;
    const plan = editorPlan(this.deps.platform!, target);
    const row = this.items.get(target)!;
    const stop = new AbortController();
    const job: Job = { target, stop, done: Promise.resolve() };
    this.job = job;
    row.phase = download ? 'downloading' : 'loading';
    delete row.error;
    delete row.canReload;
    this.publish();
    job.done = this.run(plan, row, download, stop.signal, mode)
      .catch(async (e) => {
        await this.refresh(plan, row);
        if (!stop.signal.aborted) {
          this.markFailed(row, e);
        }
      })
      .finally(() => {
        if (this.job === job) this.job = undefined;
        this.publish();
      });
    return job;
  }
  private markFailed(row: EditorModelInfo, error: unknown) {
    delete row.inMemory;
    delete row.backend;
    row.canReload = !(error instanceof EditorFileError) && row.phase === 'installed';
    row.error = row.canReload ? 'The model could not start. Free some memory, try a smaller model or reload it.' : fileFailure(error);
    row.phase = 'error';
  }

  private async run(plan: EditorPlan, row: EditorModelInfo, download: boolean, signal: AbortSignal, mode: 'restore' | 'activate') {
    if (download) {
      let last = 0;
      await this.deps.files.install(plan, signal, (received, verifying) => {
        if (signal.aborted) return;
        row.received = received;
        row.phase = verifying ? 'verifying' : 'downloading';
        if (verifying || Date.now() - last >= 175) {
          this.publish();
          last = Date.now();
        }
      });
      row.phase = 'installed';
      row.received = plan.bytes;
    }
    if (this.selected !== plan.target || !this.enabled) return;
    signal.throwIfAborted();
    row.phase = 'loading';
    this.publish();
    const runtime = this.deps.create(
      plan,
      (backend) => {
        if (!signal.aborted) {
          row.inMemory = !!backend;
          if (backend) row.backend = backend;
          this.publish();
        }
      },
      (error) => {
        // A cold start after an idle release can fail after initial activation.
        // Serialize with switches and removals so a late failure cannot detach another engine.
        void this.order(async () => {
          if (this.current?.runtime !== runtime) return;
          await this.drop();
          await this.refresh(plan, row);
          this.markFailed(row, error);
          this.publish();
        });
      }
    );
    try {
      await runtime.load(signal, mode);
      signal.throwIfAborted();
      const detach = this.deps.device.attach(runtime);
      this.current = { target: plan.target, runtime, detach };
      row.phase = 'ready';
      if (mode === 'activate') await this.deps.files.retireOlder(plan).catch(() => {});
    } catch (e) {
      await runtime.close();
      throw e;
    }
  }

  async dispose() {
    this.closing = true;
    this.job?.stop.abort();
    this.current?.detach();
    await this.operations;
    await this.cancel();
    await this.drop();
  }
}
