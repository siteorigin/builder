import type { LocalStudent } from '@shared/ai-students';
import type {
  EditorMemory,
  EditorMemoryTarget,
  EditorBuffers,
  EditorPerformance,
  EditorPrecision,
  EditorBackend,
  EditorModelAction,
  EditorModelInfo,
  EditorModelPlatform,
  EditorModelStatus
} from '@shared/editor-models';
import type { DeviceModels } from '../on-device';
import { editorInstallKey, editorPrecisions, editorPlan, type EditorPlan } from './catalogue';
import { EditorFileError, fileFailure, type EditorFiles } from './files';
import { editorBuffers, editorWorkingMemory, recommendEditor } from './memory';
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
type Job = { row: EditorModelInfo; stop: AbortController; done: Promise<void> };
type Active = { row: EditorModelInfo; buffers: EditorBuffers; runtime: LoadedEditor; detach: () => void };

/** Owns the installation queue, activation and lifetime of Studio's editor-only
 * device. Starting or stopping it never opens a remote model or changes a chat. */
export class EditorModelService {
  private sequence = 0;
  private readonly items = new Map<string, EditorModelInfo>();
  private current?: Active;
  private job?: Job;
  private selected: EditorModelInfo | null = null;
  private performance: EditorPerformance = 'auto';
  private memoryTarget: EditorMemoryTarget = 0;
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
    for (const target of ['local-2b', 'local-0.8b', 'local-4b'] as const) {
      for (const precision of editorPrecisions(this.deps.platform, target)) {
        const plan = editorPlan(this.deps.platform, target, precision);
        const row: EditorModelInfo = {
          target,
          precision,
          version: plan.version,
          bytes: plan.bytes,
          memoryBytes: editorWorkingMemory(plan.platform, target, plan.bytes, plan.buffers),
          received: 0,
          phase: 'available'
        };
        await this.refresh(plan, row);
        this.items.set(editorInstallKey(target, precision), row);
      }
    }
  }
  private find(target: LocalStudent, precision: EditorPrecision) {
    return this.items.get(editorInstallKey(target, precision));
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
  private buffers(row: EditorModelInfo, memory: EditorMemory, performance = this.performance, target = this.memoryTarget) {
    return editorBuffers(performance, memory, target, editorWorkingMemory(this.deps.platform!, row.target, row.bytes, 'balanced'));
  }
  private snapshot(): EditorModelStatus {
    const { platform, downloads } = this.deps;
    const memory = this.deps.memory();
    const allowance = this.memoryTarget ? Math.min(memory.available, this.memoryTarget * 1024 ** 3) : memory.available;
    const models = [...this.items.values()].map((item) => {
      const buffers = this.current?.row === item ? this.current.buffers : this.buffers(item, memory);
      return { ...item, memoryBytes: editorWorkingMemory(platform!, item.target, item.bytes, buffers) };
    });
    const preferred = recommendEditor(memory);
    const ranks: LocalStudent[] = ['local-4b', 'local-2b', 'local-0.8b'];
    const candidates = preferred ? ranks.slice(ranks.indexOf(preferred)) : [];
    // Prefer the standard weights at a given size. Never recommend a preset
    // whose estimated footprint is already beyond the available memory.
    const suggestion = candidates.flatMap((target) =>
      models
        .filter((item) => item.target === target && item.memoryBytes <= allowance)
        .sort((a, b) => Number(b.precision === 'q6') - Number(a.precision === 'q6'))
    )[0];
    const basis = this.selected ?? suggestion;
    return {
      platform,
      memory,
      memoryTarget: this.memoryTarget,
      recommended: suggestion?.target ?? null,
      recommendedPrecision: suggestion?.precision ?? 'q6',
      performance: this.performance,
      resolvedPerformance: this.current?.buffers ?? (basis ? this.buffers(basis, memory) : editorBuffers(this.performance, memory)),
      downloads,
      sequence: this.sequence,
      active: this.current?.row.target ?? null,
      activePrecision: this.current?.row.precision ?? null,
      models,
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
    const { row } = active;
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
  async switchSize(
    target: LocalStudent | null,
    precision: EditorPrecision = 'q6',
    performance: EditorPerformance = this.performance,
    memoryTarget: EditorMemoryTarget = this.memoryTarget
  ) {
    let ready = false;
    await this.order(async () => {
      const previous = this.current?.row;
      const oldPerformance = this.performance;
      const oldTarget = this.memoryTarget;
      if (target === null) {
        // Detach while still idle. Waiting for the preference write first would admit a new local request.
        if (previous) this.requireIdle();
        this.selected = null;
        await Promise.all([this.drop(), this.cancel()]);
        this.publish();
        ready = true;
        return;
      }
      const row = this.find(target, precision);
      if (!row) return;
      if (!previous || (previous === row && oldPerformance === performance && oldTarget === memoryTarget)) {
        ready = true;
        return;
      }
      this.requireIdle();
      if (this.job || (row !== previous && row.phase !== 'installed' && !row.canReload)) return;
      if (previous === row && this.current?.buffers === this.buffers(row, this.deps.memory(), performance, memoryTarget)) {
        // A preference may resolve to the same native options. Apply it in sync after the settings write.
        ready = true;
        return;
      }
      const mode = previous === row && !previous.inMemory ? 'restore' : 'activate';
      const previousMode = previous.inMemory ? 'activate' : 'restore';
      await this.drop();
      if (this.closing || !this.wanted) return;
      this.performance = performance;
      this.memoryTarget = memoryTarget;
      this.selected = row;
      await this.start(row, false, mode)?.done;
      ready = this.current?.row === row && this.wanted && !this.closing;
      if (!ready) {
        this.selected = previous;
        this.performance = oldPerformance;
        this.memoryTarget = oldTarget;
        if (this.wanted && !this.closing) this.start(previous, false, previousMode);
      }
    });
    return ready;
  }

  /** Follow the preference even if files are missing. Rendering a pinned but
   * unavailable model is safer than silently switching a chat to the network. */
  sync(
    enabled: boolean,
    target: LocalStudent | null,
    mode: 'restore' | 'activate' = 'activate',
    precision: EditorPrecision = 'q6',
    performance: EditorPerformance = 'auto',
    memoryTarget: EditorMemoryTarget = 0
  ) {
    this.wanted = enabled;
    if (!enabled) this.job?.stop.abort();
    return this.order(async () => {
      const selected = target ? (this.find(target, precision) ?? null) : null;
      const preferenceChanged = this.performance !== performance || this.memoryTarget !== memoryTarget;
      if (this.enabled === enabled && this.selected === selected && !preferenceChanged) return;
      this.enabled = enabled;
      this.selected = selected;
      this.performance = performance;
      this.memoryTarget = memoryTarget;
      const buffersChanged = preferenceChanged && selected && this.current?.buffers !== this.buffers(selected, this.deps.memory());
      if (!enabled || this.current?.row !== selected || buffersChanged) {
        await this.cancel();
        await this.drop();
      }
      if (enabled && selected && (selected.phase === 'installed' || selected.canReload)) this.start(selected, false, mode);
      this.publish();
    });
  }

  async act(target: LocalStudent, action: EditorModelAction, precision: EditorPrecision = 'q6') {
    // A switch waits inside the queue. Cancel its load before queuing the acknowledgement.
    if (action === 'pause' && this.job && this.job.row === this.find(target, precision)) this.job.stop.abort();
    await this.order(async () => {
      const row = this.find(target, precision);
      if (!this.deps.platform || !row) return;
      if (action === 'unload') {
        if (this.current?.row === row) {
          this.requireIdle();
          await this.current.runtime.unload();
        }
        return;
      }
      if (action === 'pause' || action === 'remove') {
        if (this.job?.row === row) await this.cancel();
        if (action === 'remove') {
          if (this.current?.row === row) {
            this.requireIdle();
            await this.drop();
          }
          try {
            await this.deps.files.remove(editorPlan(this.deps.platform, target, precision));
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
      if (!this.enabled || this.current?.row === row || this.job?.row === row) return;
      if (action === 'reload' && row !== this.selected) return;
      if (action === 'download' && (!this.deps.downloads || row.phase === 'installed')) return;
      await this.cancel();
      this.start(row, action === 'download');
    });
    return this.status();
  }
  private start(row: EditorModelInfo, download: boolean, mode: 'restore' | 'activate' = 'activate') {
    if (this.closing) return;
    const plan = editorPlan(this.deps.platform!, row.target, row.precision, this.buffers(row, this.deps.memory()));
    const stop = new AbortController();
    const job: Job = { row, stop, done: Promise.resolve() };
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
    if (this.selected !== row || !this.enabled) return;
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
      this.current = { row, buffers: plan.buffers, runtime, detach };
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
