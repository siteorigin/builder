import { deviceAdapter, type LoadedStudent } from '@agent/on-device';
import type { AgentModelAdapter } from '@agent/types';
import { localStudentName, studentModel, type LocalStudent } from '@shared/ai-students';
import type { BundledModelRuntime } from './bundled-model';

/** One generation of the weights for Welcome, Personalize and automatic editor chats.
 * Replacing the weights cancels old requests. A previous load's cleanup cannot unload its successor. */
export class DeviceModels implements BundledModelRuntime {
  private current?: {
    target: LocalStudent;
    lifetime: AbortController;
    adapter: AgentModelAdapter;
    thinking?: AgentModelAdapter;
    images?: AgentModelAdapter;
  };
  private readonly changes = new Set<() => void>();
  get target() {
    return this.current?.target ?? null;
  }
  state() {
    return this.current ? ('ready' as const) : ('unavailable' as const);
  }
  model() {
    return this.current ? localStudentName(this.current.target) : undefined;
  }
  windowTokens() {
    return this.current?.adapter.capabilities().contextWindowTokens;
  }
  open() {
    return this.current ? { adapter: this.current.adapter, model: studentModel(this.current.target) } : null;
  }
  /** Only the chat adapters from this load. Reloading even the same weights expires a grant. */
  ownsChatAdapter(adapter: AgentModelAdapter): boolean {
    const current = this.current;
    return !!current && (adapter === current.adapter || (!!current.thinking && adapter === current.thinking));
  }
  /** Descriptions are a separate one-picture task. Assistant and teacher conversations stay text only. */
  describer() {
    const loaded = this.current;
    return loaded?.images ? { target: loaded.target, adapter: loaded.images } : null;
  }
  onChange(fn: () => void) {
    this.changes.add(fn);
    return () => this.changes.delete(fn);
  }
  private changed() {
    for (const fn of [...this.changes]) fn();
  }

  attach(model: LoadedStudent): () => void {
    const lifetime = new AbortController();
    const adapter = deviceAdapter(model, lifetime.signal);
    const previous = this.current;
    const images = model.canDescribeImages === true ? deviceAdapter(model, lifetime.signal, 'description') : undefined;
    const thinking = model.thinkingTokens ? deviceAdapter(model, lifetime.signal, 'thinking') : undefined;
    this.current = { target: model.target, lifetime, adapter, thinking, images };
    previous?.lifetime.abort();
    this.changed();
    return () => {
      if (this.current?.lifetime !== lifetime) return;
      this.current = undefined;
      lifetime.abort();
      this.changed();
    };
  }
  forChat(target: LocalStudent, model: string | null, thinking = false) {
    const opened = this.open();
    if (!opened || this.target !== target || opened.model !== model)
      return { error: 'The on-device model is no longer loaded. Try again when it is ready.' };
    const adapter = thinking ? this.current?.thinking : opened.adapter;
    if (!adapter) return { error: 'Thinking needs a downloaded editor model. Choose one in Settings or turn off Thinking.' };
    return { ...opened, adapter, provider: 'local' as const, onDevice: target };
  }
}

/** SiteOrigin Studio's loader calls attach once the weights are ready and the returned cleanup on release. */
export const onDeviceModels = new DeviceModels();

/** The downloaded models support editor tools and Personalize with AI's requests, which need no tools (#6993). They
 * cannot replace a bundled design finder or image describer. */
export const editorDevice = new DeviceModels();
export const chatDevice = () => (editorDevice.target ? editorDevice : onDeviceModels);

/** The model Personalize with AI drafts with: the offline editor while it is started, else the bundled model. */
export const personalizeDevice: BundledModelRuntime = {
  state: () => chatDevice().state(),
  model: () => chatDevice().model(),
  open: () => chatDevice().open(),
  onChange(cb) {
    let chosen = chatDevice();
    const offs = [editorDevice, onDeviceModels].map((device) =>
      device.onChange(() => {
        const was = chosen;
        chosen = chatDevice();
        // The one standing by coming or going changes nothing for a draft under way on the other.
        if (device === was || device === chosen) cb();
      })
    );
    return () => offs.forEach((off) => off());
  }
};
